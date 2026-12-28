/** Everything that talks to the Stellar network. */
import { contract, Keypair, rpc } from "@stellar/stellar-sdk";

export const NETWORK = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
  friendbot: "https://friendbot.stellar.org",
  explorer: "https://stellar.expert/explorer/testnet",
};
export const MAX_BATCH = 20; // must match the contract

export const Outcome = { Paid: 0, Held: 1, Repeat: 2, Recorded: 3, Duplicate: 4, Unpayable: 5 } as const;
export type Outcome = (typeof Outcome)[keyof typeof Outcome];
export const HoldStatus = { Pending: 0, Released: 1, Declined: 2 } as const;
export type HoldStatus = (typeof HoldStatus)[keyof typeof HoldStatus];

export interface Payment { tag: Buffer; to: string; amount: bigint }
export interface PaymentRecord { tag: Buffer; amount: bigint }
export interface HoldRef { tag: Uint8Array; holder: string }
export interface Hold {
  to: string; amount: bigint; first_agency: string;
  holder_approved: boolean; first_approved: boolean; status: HoldStatus;
}
export interface Claim { agency: string; amount: bigint; external: boolean }
export type Stats = Record<
  `${"paid" | "recorded" | "blocked" | "held" | "released" | "declined"}_${"count" | "total"}`, bigint | number>;

type Tx<T> = Promise<contract.AssembledTransaction<T>>;
type Fallible<T> = Tx<contract.Result<T>>;
interface Methods {
  fund(a: { agency: string; amount: bigint }): Fallible<void>;
  withdraw(a: { agency: string; amount: bigint }): Fallible<void>;
  pay(a: { agency: string; round: number; payments: Payment[] }): Fallible<Outcome[]>;
  record(a: { agency: string; round: number; records: PaymentRecord[] }): Fallible<Outcome[]>;
  review(a: { reviewer: string; round: number; tag: Buffer; holder: string; approve: boolean }): Fallible<HoldStatus>;
  balance(a: { agency: string }): Tx<bigint>;
  holds(a: { round: number; start: number; limit: number }): Tx<HoldRef[]>;
  hold(a: { round: number; tag: Buffer; holder: string }): Tx<Hold | undefined>;
  claim(a: { round: number; tag: Buffer }): Tx<Claim | undefined>;
  stats(a: { round: number }): Tx<Stats>;
  last_round(a: { agency: string }): Tx<number>;
  agencies(): Tx<string[]>;
  token(): Tx<string>;
}

export interface Sent<T> { value: T; txHash: string }

export class Chain {
  readonly contractId: string;
  private readonly api: Methods;
  private constructor(api: Methods, contractId: string) {
    this.api = api;
    this.contractId = contractId;
  }

  /** Without a key the connection is read-only. */
  static async connect(contractId: string, key?: Keypair): Promise<Chain> {
    const signer = key ? contract.basicNodeSigner(key, NETWORK.passphrase) : {};
    const client = await contract.Client.from({
      contractId, rpcUrl: NETWORK.rpcUrl, networkPassphrase: NETWORK.passphrase,
      ...(key ? { publicKey: key.publicKey() } : {}), ...signer,
    });
    return new Chain(client as unknown as Methods, contractId);
  }

  fund = (agency: string, amount: bigint) => send(() => this.api.fund({ agency, amount }));
  withdraw = (agency: string, amount: bigint) => send(() => this.api.withdraw({ agency, amount }));
  review = (reviewer: string, round: number, tag: Buffer, holder: string, approve: boolean) =>
    send(() => this.api.review({ reviewer, round, tag, holder, approve }));

  /** Sends in batches. `onBatch` runs after each one, so progress survives a later failure. */
  pay = (agency: string, round: number, items: Payment[], onBatch: (s: Sent<Outcome[]>, start: number) => void) =>
    inBatches(items, (payments) => send(() => this.api.pay({ agency, round, payments })), onBatch);
  record = (agency: string, round: number, items: PaymentRecord[], onBatch: (s: Sent<Outcome[]>, start: number) => void) =>
    inBatches(items, (records) => send(() => this.api.record({ agency, round, records })), onBatch);

  balance = async (agency: string) => (await this.api.balance({ agency })).result;
  claim = async (round: number, tag: Buffer) => (await this.api.claim({ round, tag })).result;
  hold = async (round: number, tag: Buffer, holder: string) => (await this.api.hold({ round, tag, holder })).result;
  /** The highest round this agency has used, or 0. */
  lastRound = async (agency: string) => Number((await this.api.last_round({ agency })).result);
  agencies = async () => (await this.api.agencies()).result;
  token = async () => (await this.api.token()).result;
  stats = async (round: number) => (await this.api.stats({ round })).result;

  async holds(round: number): Promise<(Hold & { tag: string; holder: string })[]> {
    const refs: HoldRef[] = [];
    for (;;) {
      const page = (await this.api.holds({ round, start: refs.length, limit: MAX_BATCH })).result;
      refs.push(...page);
      if (page.length < MAX_BATCH) break;
    }
    return Promise.all(refs.map(async (r) => {
      const tag = Buffer.from(r.tag);
      const hold = (await this.api.hold({ round, tag, holder: r.holder })).result;
      if (!hold) throw new Error("A held payment is listed but missing");
      return { ...hold, tag: tag.toString("hex"), holder: r.holder };
    }));
  }
}

async function inBatches<T>(
  items: T[], run: (batch: T[]) => Promise<Sent<Outcome[]>>, onBatch: (s: Sent<Outcome[]>, start: number) => void,
) {
  for (let start = 0; start < items.length; start += MAX_BATCH) {
    onBatch(await run(items.slice(start, start + MAX_BATCH)), start);
  }
}

const UNCONFIRMED = "The network did not confirm the transaction. Submit the file again; nobody is paid twice";
const { SendFailed, TransactionStillPending } = contract.SentTransaction.Errors;

async function send<T>(build: () => Fallible<T>, retries = 2): Promise<Sent<T>> {
  const tx = await build();
  if (tx.result.isErr()) throw new Error(tx.result.unwrapErr().message); // written in the contract
  let sent;
  try {
    sent = await tx.signAndSend();
  } catch (e) {
    if (e instanceof TransactionStillPending) throw new Error(UNCONFIRMED);
    // The network turned it away before accepting it, for example when it is busy, so it is safe to build it again.
    if (e instanceof SendFailed && !e.message.includes("DUPLICATE")) {
      if (retries === 0) throw new Error("The network is busy. Nothing was sent. Try again in a minute");
      await new Promise((r) => setTimeout(r, 3_000));
      return send(build, retries - 1);
    }
    throw e;
  }
  const txHash = sent.sendTransactionResponse?.hash;
  const status = sent.getTransactionResponse?.status;
  // A failed transaction changes nothing. It happens when the partner helps the same family at the same moment,
  // so check again: the payment is then held. An unconfirmed one might still go through, so never resend that here.
  if (status === rpc.Api.GetTransactionStatus.FAILED && retries > 0) return send(build, retries - 1);
  if (status !== rpc.Api.GetTransactionStatus.SUCCESS || !txHash) {
    throw new Error(UNCONFIRMED);
  }
  return { value: sent.result.unwrap(), txHash };
}
