/**
 * One agency's server. Run it once per agency; each holds only its own files and keys.
 *   node src/agency.ts a
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, HoldStatus, Outcome } from "./chain.ts";
import { applyKey, householdCodes, type AskPeer, type KeyPair } from "./codes.ts";
import { folder, paths, readJson, type Programme, type Secrets, type Side, type Store } from "./config.ts";
import { codeInput } from "./ids.ts";
import { formatAmount, parseAmount, readPayoutFile, type PayoutRow } from "./payouts.ts";
import { splitFile } from "./sdp.ts";
import { askOver, DailyLimit, hex, MAX_POINTS, openRequest, type Post, type SignedRequest } from "./peer.ts";

/** What this agency remembers about its own households, so staff can recognise a held case. */
interface Case { id: string; amount: string; outcome: Outcome; txHash: string }
/** Exactly what the other agency was sent, so the demo can show it. */
export interface Shared { count: number; sample: string[] }
export interface FileResult { rows: RowResult[]; shared: Shared }
export interface RowResult { id: string; amount: string; status: string; note?: string; txHash?: string }

const LABELS: Record<Outcome, string> = { 0: "paid", 1: "held", 2: "repeat", 3: "recorded", 4: "duplicate", 5: "unpayable" };
const DAILY_CHECKS = Number(process.env.ONCEPAID_DAILY_CHECKS ?? 5_000);

/** Something staff should confirm before the money moves. */
export class RoundWarning extends Error {
  readonly partnerRound: number;
  constructor(message: string, partnerRound: number) { super(message); this.partnerRound = partnerRound; }
}

export interface Options {
  store?: Store;
  post?: Post;
  /** Rebuild lost case notes from the sample file and the ledger. For the hosted demo, which forgets when it restarts. */
  rebuild?: boolean;
  /** Most money one file or one withdrawal may move. For the hosted demo, which strangers share. */
  cap?: bigint;
}

export class Agency {
  readonly key: Keypair;
  private readonly matching: KeyPair;
  private readonly peer: Programme["agencies"][Side];
  private readonly limit: DailyLimit;
  private readonly cases: Record<string, Case>;
  readonly side: Side;
  readonly programme: Programme;
  private readonly chain: Chain;
  readonly store: Store;
  private readonly post: Post | undefined;
  private readonly rebuild: boolean;
  private readonly cap: bigint | undefined;
  private busy: Promise<unknown> = Promise.resolve();

  constructor(side: Side, programme: Programme, secrets: Secrets, chain: Chain, options: Options = {}) {
    this.side = side;
    this.store = options.store ?? folder(paths.agency(side));
    this.post = options.post;
    this.rebuild = options.rebuild ?? false;
    this.cap = options.cap;
    this.programme = programme;
    this.chain = chain;
    this.key = Keypair.fromSecret(secrets.stellar);
    this.peer = programme.agencies[side === "a" ? "b" : "a"];
    this.matching = {
      secretKey: Uint8Array.from(Buffer.from(secrets.matching, "hex")),
      publicKey: Uint8Array.from(Buffer.from(programme.agencies[side].matchingKey, "hex")),
    };
    this.limit = new DailyLimit(DAILY_CHECKS, this.store.get("limit"), (s) => this.store.set("limit", s));
    this.cases = this.store.get("cases") ?? {};
  }

  static async open(side: Side): Promise<Agency> {
    const programme = readJson<Programme>(paths.programme), secrets = readJson<Secrets>(paths.secrets(side));
    if (!programme || !secrets) throw new Error("Run `npm run setup` first");
    return new Agency(side, programme, secrets, await Chain.connect(programme.contractId, Keypair.fromSecret(secrets.stellar)));
  }

  /** Answer the other agency. We see random-looking points, never IDs. */
  evaluate(request: SignedRequest) {
    const points = openRequest(request, this.key.publicKey(), this.peer.address);
    this.limit.take(points.length);
    const reply = applyKey(this.matching, points);
    return { points: reply.points.map(hex), proof: hex(reply.proof) };
  }

  /** Check a payout file and pay everyone who was not already helped this round. */
  pay = (csv: string, round: number, confirmed = false) => this.exclusively(async () => {
    await this.checkRound(round, confirmed);
    const rows = readPayoutFile(csv, { needWallet: true });
    this.checkCap(rows.reduce((sum, r) => sum + r.amount, 0n));
    return this.submit(rows, round, (items, onBatch) =>
      this.chain.pay(this.key.publicKey(), round, items.map((i) => ({ tag: i.tag, to: i.row.wallet!, amount: i.row.amount })), onBatch));
  });

  /** Check a file that another system will pay. Returns a file that is safe to pay and one for people to look at. */
  reserve = (csv: string, round: number, idColumn?: string, confirmed = false) => this.exclusively(async () => {
    await this.checkRound(round, confirmed);
    const rows = readPayoutFile(csv, { needWallet: false, ...(idColumn ? { idColumn } : {}) });
    const result = await this.submit(rows, round, (items, onBatch) =>
      this.chain.record(this.key.publicKey(), round, items.map((i) => ({ tag: i.tag, amount: i.row.amount })), onBatch));
    return { ...result, ...splitFile(rows, result.rows) };
  });

  private async submit(
    rows: PayoutRow[], round: number,
    send: (items: { row: PayoutRow; tag: Buffer }[], onBatch: Parameters<Chain["pay"]>[3]) => Promise<void>,
  ): Promise<FileResult> {
    const results: RowResult[] = rows.map((r) => ({
      id: r.id, amount: formatAmount(r.amount), status: r.problem ? "check" : "waiting", ...(r.problem ? { note: r.problem } : {}),
    }));
    const good = rows.flatMap((row, index) => (row.problem ? [] : [{ row, index }]));
    const overHttp = askOver(this.peer.url, this.key, this.peer.address, this.post);
    const shared: Shared = { count: 0, sample: [] };
    const ask: typeof overHttp = (points) => {
      shared.count += points.length;
      shared.sample = [...shared.sample, ...points.slice(0, 3).map(hex)].slice(0, 3);
      return overHttp(points);
    };
    const tags = await this.codes(good.map((g) => g.row), round, ask);
    const items = good.map((g, i) => ({ ...g, tag: tags[i]! }));
    try {
      await send(items, ({ value, txHash }, start) => {
        value.forEach((outcome, n) => {
          const { row, index, tag } = items[start + n]!;
          results[index] = { ...results[index]!, status: LABELS[outcome], txHash,
            ...(outcome === Outcome.Unpayable ? { note: "The wallet has not accepted this money. Nothing was sent" } : {}) };
          if (outcome !== Outcome.Repeat && outcome !== Outcome.Unpayable) {
            this.cases[`${round}:${tag.toString("hex")}`] = { id: row.id, amount: formatAmount(row.amount), outcome, txHash };
          }
        });
        this.store.set("cases", this.cases);
      });
    } catch (e) {
      // Earlier batches may have been paid, so report every row instead of losing them.
      for (const r of results) if (r.status === "waiting") { r.status = "not sent"; r.note = (e as Error).message; }
    }
    return { rows: results, shared };
  }

  private checkCap(units: bigint) {
    if (this.cap !== undefined && units > this.cap) throw new Error(`This shared demo moves at most ${formatAmount(this.cap)} at a time`);
  }

  private async codes(rows: PayoutRow[], round: number, ask: AskPeer): Promise<Buffer[]> {
    const inputs = rows.map((r) => codeInput(r.nationalId!, { programme: this.programme.contractId, round }));
    const peerKey = Uint8Array.from(Buffer.from(this.peer.matchingKey, "hex"));
    const codes: Uint8Array[] = [];
    for (let i = 0; i < inputs.length; i += MAX_POINTS) {
      codes.push(...await householdCodes(inputs.slice(i, i + MAX_POINTS), this.matching, peerKey, ask));
    }
    return codes.map((c) => Buffer.from(c));
  }

  async rounds() {
    const [mine, partner] = await Promise.all([this.chain.lastRound(this.key.publicKey()), this.chain.lastRound(this.peer.address)]);
    return { mine, partner };
  }

  /** Codes change every round, so agencies on different rounds cannot see each other's payments. */
  private async checkRound(round: number, confirmed: boolean) {
    const { mine, partner } = await this.rounds();
    const next = Math.max(mine, partner) + 1;
    if (round > next) throw new Error(`Round ${round} is too far ahead. The next round is ${next}`);
    if (confirmed || partner === 0 || round === partner || round === partner + 1) return;
    throw new RoundWarning(round < partner
      ? `${this.peer.name} is already on round ${partner}. In round ${round} you will not catch families they help in round ${partner}.`
      : `${this.peer.name} is still on round ${partner}. In round ${round} you will not catch families they help in round ${partner}.`, partner);
  }

  /** Results already on file for a round, by this agency's own household number. */
  async results(round: number): Promise<RowResult[]> {
    await this.restore(round);
    return Object.entries(this.cases)
      .filter(([key]) => key.startsWith(`${round}:`))
      .map(([, c]) => ({ id: c.id, amount: c.amount, status: LABELS[c.outcome], ...(c.txHash ? { txHash: c.txHash } : {}) }));
  }

  private async restore(round: number) {
    if (!this.rebuild || Object.keys(this.cases).some((k) => k.startsWith(`${round}:`))) return;
    const me = this.key.publicKey();
    if (round > await this.chain.lastRound(me)) return;
    const rows = readPayoutFile(this.store.sample(), { needWallet: true }).filter((r) => !r.problem);
    const tags = await this.codes(rows, round, askOver(this.peer.url, this.key, this.peer.address, this.post));
    await Promise.all(rows.map(async (row, i) => {
      const tag = tags[i]!, claim = await this.chain.claim(round, tag);
      if (!claim) return;
      const outcome = claim.agency === me ? (claim.external ? Outcome.Recorded : Outcome.Paid)
        : await this.chain.hold(round, tag, me) ? Outcome.Held : null;
      if (outcome !== null) this.cases[`${round}:${tag.toString("hex")}`] ??= { id: row.id, amount: formatAmount(row.amount), outcome, txHash: "" };
    }));
  }

  async reviews(round: number) {
    await this.restore(round);
    const me = this.key.publicKey();
    return (await this.chain.holds(round))
      .filter((h) => h.holder === me || h.first_agency === me)
      .map((h) => {
        const mine = h.holder === me;
        return {
          tag: h.tag, holder: h.holder, amount: formatAmount(h.amount), status: Object.keys(HoldStatus)[h.status]!.toLowerCase(),
          iAmHolder: mine, myCase: this.cases[`${round}:${h.tag}`] ?? null,
          iApproved: mine ? h.holder_approved : h.first_approved, theyApproved: mine ? h.first_approved : h.holder_approved,
        };
      });
  }

  review = (round: number, tag: string, holder: string, approve: boolean) => this.exclusively(async () => {
    if (!/^[0-9a-f]{64}$/.test(tag)) throw new Error("Bad case number");
    const { value, txHash } = await this.chain.review(this.key.publicKey(), round, Buffer.from(tag, "hex"), holder, approve);
    return { status: Object.keys(HoldStatus)[value]!.toLowerCase(), txHash };
  });

  /** Move money between this agency's own wallet and its deposit in the contract. */
  move = (amount: string, add: boolean) => this.exclusively(async () => {
    const units = parseAmount(amount.trim());
    if (units === null) throw new Error("Enter an amount above zero, such as 500");
    this.checkCap(units);
    const me = this.key.publicKey();
    return { txHash: (await (add ? this.chain.fund(me, units) : this.chain.withdraw(me, units))).txHash };
  });

  async summary() {
    return { ...this.programme.agencies[this.side], balance: formatAmount(await this.chain.balance(this.key.publicKey())) };
  }

  /** One transaction at a time: a Stellar account's transactions are numbered in order. */
  private exclusively<T>(work: () => Promise<T>): Promise<T> {
    const run = this.busy.then(work, work);
    this.busy = run.catch(() => {});
    return run;
  }
}

const round = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000) throw new Error("The round must be a whole number from 1");
  return n;
};

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 5_000_000) throw new Error("The file is too large");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Answers the other agency (`peer`), this agency's own staff (`staff`), or both. */
export function handler(agency: Agency, open: { peer?: boolean; staff?: boolean } = { peer: true, staff: true }) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const reply = (code: number, body: object) => {
      res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url!, "http://localhost");
      const route = `${req.method} ${url.pathname}`;
      if (req.method === "POST" && req.headers["content-type"] !== "application/json") return reply(415, { error: "Send JSON" });
      if (open.peer && route === "POST /peer/evaluate") return reply(200, agency.evaluate(await readBody(req)));
      // Staff routes. The browser cannot be tricked into calling these from another site: this header forces a CORS check.
      if (!open.staff || req.headers["x-oncepaid"] !== "staff") return reply(403, { error: "Not allowed" });
      switch (route) {
        case "GET /summary": return reply(200, await agency.summary());
        case "GET /sample": return reply(200, { csv: agency.store.sample() });
        case "GET /results": return reply(200, await agency.results(round(url.searchParams.get("round"))));
        case "GET /rounds": return reply(200, await agency.rounds());
        case "GET /reviews": return reply(200, await agency.reviews(round(url.searchParams.get("round"))));
        case "POST /pay": { const b = await readBody(req); return reply(200, await agency.pay(String(b.csv), round(b.round), b.confirmRound === true)); }
        case "POST /reserve": {
          const b = await readBody(req);
          return reply(200, await agency.reserve(String(b.csv), round(b.round), b.idColumn ? String(b.idColumn) : undefined, b.confirmRound === true));
        }
        case "POST /deposit": return reply(200, await agency.move(String((await readBody(req)).amount), true));
        case "POST /withdraw": return reply(200, await agency.move(String((await readBody(req)).amount), false));
        case "POST /review": {
          const b = await readBody(req);
          if (typeof b.approve !== "boolean") throw new Error("Choose approve or decline");
          return reply(200, await agency.review(round(b.round), String(b.tag), String(b.holder), b.approve));
        }
        default: return reply(404, { error: "Not found" });
      }
    } catch (e) {
      if (e instanceof RoundWarning) return reply(409, { error: e.message, confirm: true, partnerRound: e.partnerRound });
      reply(400, { error: (e as Error).message });
    }
  };
}

export function serve(agency: Agency, port: number, host = "127.0.0.1", open?: Parameters<typeof handler>[1]) {
  const server = createServer(handler(agency, open));
  return new Promise<typeof server>((ok, fail) => server.once("error", fail).listen(port, host, () => ok(server)));
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const side = process.argv[2];
  if (side !== "a" && side !== "b") throw new Error("Usage: node src/agency.ts a|b");
  const agency = await Agency.open(side);
  const { name, url } = agency.programme.agencies[side];
  await serve(agency, Number(new URL(url).port));
  console.log(`${name} is running at ${url}`);
}
