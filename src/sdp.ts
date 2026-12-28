/**
 * Works alongside the Stellar Disbursement Platform (SDP): check its payout file before uploading it there.
 *   npm run check-file -- a 1 payouts.csv verification
 * The agency servers must be running. Pass "verification" only for files that verify people by national ID,
 * or "phone" to match by phone number. Add --confirm-round to go ahead when the agencies are on different rounds.
 */
import { readFileSync } from "node:fs";
import type { RowResult } from "./agency.ts";
import { paths, readJson, writePrivate, type Programme } from "./config.ts";
import { toCsv } from "./csv.ts";
import type { PayoutRow } from "./payouts.ts";

const REASONS: Record<string, string> = {
  duplicate: "Another agency already helped this household this round",
  repeat: "You already checked this household this round",
};

/** `clean` keeps the original columns and order. Everything not cleared goes to `review` with a reason. */
export function splitFile(rows: PayoutRow[], results: RowResult[]): { clean: string; review: string } {
  const columns = Object.keys(rows[0]!.source);
  const cleared = rows.filter((_, i) => results[i]!.status === "recorded").map((r) => r.source);
  const others = rows.flatMap((r, i) => {
    const { status, note } = results[i]!;
    return status === "recorded" ? [] : [{ ...r.source, reason: note ?? REASONS[status] ?? status }];
  });
  return { clean: toCsv(columns, cleared), review: toCsv([...columns, "reason"], others) };
}

if (process.argv[1] === import.meta.filename) {
  const confirmRound = process.argv.includes("--confirm-round");
  const [side, round, file, idColumn] = process.argv.slice(2).filter((a) => a !== "--confirm-round");
  if ((side !== "a" && side !== "b") || !round || !file) {
    console.error("Usage: npm run check-file -- <a|b> <round> <file.csv> [ID column]");
    process.exit(2);
  }
  const programme = readJson<Programme>(paths.programme);
  if (!programme) throw new Error("Run `npm start` first");
  const res = await fetch(`${programme.agencies[side].url}/reserve`, {
    method: "POST", headers: { "content-type": "application/json", "x-oncepaid": "staff" },
    body: JSON.stringify({ csv: readFileSync(file, "utf8"), round, idColumn, confirmRound }),
  }).catch(() => { throw new Error("The agency server is not running. Start it with `npm start`"); });
  const body = await res.json() as { rows: RowResult[]; clean: string; review: string; error?: string };
  if (!res.ok) {
    console.error(body.error + (res.status === 409 ? " Add --confirm-round to go ahead anyway." : ""));
    process.exit(1);
  }
  const base = file.replace(/\.csv$/i, "");
  writePrivate(`${base}.clean.csv`, body.clean);
  writePrivate(`${base}.review.csv`, body.review);
  const safe = body.rows.filter((r) => r.status === "recorded").length;
  console.log(`${safe} safe to pay: ${base}.clean.csv\n${body.rows.length - safe} need a person: ${base}.review.csv`);
}
