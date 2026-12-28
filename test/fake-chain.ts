/** An in-memory copy of the contract's rules, so tests need no network. The real contract has its own tests. */
import { HoldStatus, Outcome, type Chain, type Hold, type Payment } from "../src/chain.ts";

export class FakeChain {
  claims = new Map<string, string>();
  held = new Map<string, Hold & { tag: string; holder: string; round: number }>();
  balances = new Map<string, bigint>();
  failAfter = Infinity;
  rounds = new Map<string, number>();
  closed = new Set<string>(); // wallets that never accepted the token
  private n = 0;
  private hash = () => (++this.n).toString(16).padStart(64, "0");

  as = (): Chain => this as unknown as Chain;
  lastRound = async (a: string) => this.rounds.get(a) ?? 0;
  claim = async (round: number, tag: Buffer) => {
    const agency = this.claims.get(`${round}:${tag.toString("hex")}`);
    return agency ? { agency, amount: 0n, external: false } : undefined;
  };
  hold = async (round: number, tag: Buffer, holder: string) => this.held.get(`${round}:${tag.toString("hex")}:${holder}`);
  private useRound(a: string, round: number) {
    if (round > Math.max(0, ...this.rounds.values()) + 1) throw new Error("Rounds go up one at a time. Check the round number with the other agency");
    this.rounds.set(a, Math.max(round, this.rounds.get(a) ?? 0));
  }
  balance = async (a: string) => this.balances.get(a) ?? 0n;
  holds = async (round: number) => [...this.held.values()].filter((h) => h.round === round);
  private spend = (a: string, v: bigint) => this.balances.set(a, (this.balances.get(a) ?? 0n) - v);

  private async batches<T extends { tag: Buffer; amount: bigint }>(
    agency: string, round: number, items: T[], one: (item: T) => Outcome, onBatch: (s: { value: Outcome[]; txHash: string }, start: number) => void,
  ) {
    for (let i = 0; i < items.length; i += 20) {
      this.useRound(agency, round);
      if (i / 20 >= this.failAfter) throw new Error("The network did not confirm the transaction");
      onBatch({ value: items.slice(i, i + 20).map(one), txHash: this.hash() }, i);
    }
  }
  pay = (agency: string, round: number, items: Payment[], onBatch: Parameters<Chain["pay"]>[3]) =>
    this.batches(agency, round, items, (p) => {
      const tag = p.tag.toString("hex"), first = this.claims.get(`${round}:${tag}`), key = `${round}:${tag}:${agency}`;
      if (first === agency || this.held.has(key)) return Outcome.Repeat;
      if (!first && this.closed.has(p.to)) return Outcome.Unpayable;
      this.spend(agency, p.amount);
      if (!first) { this.claims.set(`${round}:${tag}`, agency); return Outcome.Paid; }
      this.held.set(key, { tag, holder: agency, round, to: p.to, amount: p.amount, first_agency: first,
        holder_approved: false, first_approved: false, status: HoldStatus.Pending });
      return Outcome.Held;
    }, onBatch);
  record = (agency: string, round: number, items: { tag: Buffer; amount: bigint }[], onBatch: Parameters<Chain["record"]>[3]) =>
    this.batches(agency, round, items, (p) => {
      const key = `${round}:${p.tag.toString("hex")}`, first = this.claims.get(key);
      if (!first) { this.claims.set(key, agency); return Outcome.Recorded; }
      return first === agency ? Outcome.Repeat : Outcome.Duplicate;
    }, onBatch);
  fund = async (agency: string, amount: bigint) => { this.spend(agency, -amount); return { value: undefined, txHash: this.hash() }; };
  withdraw = async (agency: string, amount: bigint) => {
    if ((await this.balance(agency)) < amount) throw new Error("Not enough money on deposit");
    this.spend(agency, amount);
    return { value: undefined, txHash: this.hash() };
  };
  review = async (who: string, round: number, tag: Buffer, holder: string, approve: boolean) => {
    const h = this.held.get(`${round}:${tag.toString("hex")}:${holder}`);
    if (!h) throw new Error("That held payment does not exist");
    if (!approve) { h.status = HoldStatus.Declined; this.spend(holder, -h.amount); }
    else {
      if (who === h.holder) h.holder_approved = true; else h.first_approved = true;
      if (h.holder_approved && h.first_approved) h.status = HoldStatus.Released;
    }
    return { value: h.status, txHash: this.hash() };
  };
}
