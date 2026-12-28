/** Turn an agency's payout file into rows that can be checked. */
import { StrKey } from "@stellar/stellar-sdk";
import { parseCsv } from "./csv.ts";
import { normaliseId, normalisePhone } from "./ids.ts";

export interface PayoutRow {
  /** The original columns, so the file can be written back unchanged. */
  source: Record<string, string>;
  id: string;
  amount: bigint;
  wallet: string | null;
  /** Standardised government ID, or phone number when the file is matched by phone. Never leaves this agency. */
  nationalId: string | null;
  /** Why a person must look at this row, if they must. */
  problem: string | null;
}

export const MAX_ROWS = 10_000; // same cap as the Stellar Disbursement Platform
const UNITS = 10_000_000n; // Stellar assets have 7 decimals

export function parseAmount(text: string): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{1,7}))?$/.exec(text);
  if (!m) return null;
  const units = BigInt(m[1]!) * UNITS + BigInt((m[2] ?? "").padEnd(7, "0"));
  return units > 0n ? units : null;
}

export function formatAmount(units: bigint): string {
  const cents = (units % UNITS).toString().padStart(7, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${units / UNITS}.${cents}`;
}

/**
 * Accepts the Stellar Disbursement Platform's columns. The government ID comes from
 * `nationalId`, or from `idColumn` (e.g. "verification" for files that verify by national ID).
 * With `idColumn` "phone", families are matched by phone number. Both agencies must match by the same thing.
 */
export function readPayoutFile(text: string, opts: { idColumn?: string; needWallet: boolean }): PayoutRow[] {
  const idColumn = opts.idColumn ?? "nationalId";
  const byPhone = idColumn === "phone";
  const records = parseCsv(text);
  if (records.length === 0) throw new Error("The file has no payments");
  if (records.length > MAX_ROWS) throw new Error(`The file has more than ${MAX_ROWS} payments`);
  const required = ["id", "amount", idColumn, ...(opts.needWallet ? ["walletAddress"] : [])];
  for (const c of required) if (!(c in records[0]!)) throw new Error(`The file needs a "${c}" column`);

  const seen = new Set<string>();
  return records.map((source) => {
    const amount = parseAmount(source.amount!);
    const wallet = source.walletAddress || null;
    const nationalId = (byPhone ? normalisePhone : normaliseId)(source[idColumn]);
    let problem: string | null = null;
    if (amount === null) problem = "The amount is not valid";
    else if (nationalId === null) problem = byPhone ? "No usable phone number with a country code" : "No usable government ID";
    else if (seen.has(nationalId)) problem = byPhone ? "Same phone appears earlier in this file" : "Same ID appears earlier in this file";
    else if (opts.needWallet && !isWallet(wallet)) problem = "The wallet address is not valid";
    if (nationalId && !problem) seen.add(nationalId);
    return { source, id: source.id!, amount: amount ?? 0n, wallet, nationalId, problem };
  });
}

const isWallet = (w: string | null) =>
  w !== null && (StrKey.isValidEd25519PublicKey(w) || StrKey.isValidContract(w));
