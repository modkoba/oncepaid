/**
 * Runs the whole story on Stellar testnet with real transactions. Start the demo first (`npm start`).
 *   npm run test:testnet
 */
import assert from "node:assert/strict";
import { contract, Keypair } from "@stellar/stellar-sdk";
import { Chain, NETWORK } from "../src/chain.ts";
import { paths, readJson, type Programme, type Side } from "../src/config.ts";
import { parseCsv } from "../src/csv.ts";
import { parseAmount } from "../src/payouts.ts";

const programme = readJson<Programme>(paths.programme)!;
const chain = await Chain.connect(programme.contractId);
const token = await contract.Client.from({ contractId: programme.tokenId, rpcUrl: NETWORK.rpcUrl, networkPassphrase: NETWORK.passphrase }) as any;
const tokens = async (id: string): Promise<bigint> => (await token.balance({ id })).result;
const evidence: string[] = [];
const link = (what: string, hash: string) => evidence.push(`| ${what} | [${hash.slice(0, 8)}…](${NETWORK.explorer}/tx/${hash}) |`);

const call = async (side: Side, path: string, body?: object) => {
  const res = await fetch(programme.agencies[side].url + path, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    headers: { "content-type": "application/json", "x-oncepaid": "staff" } });
  const data = await res.json() as any;
  if (!res.ok) throw new Error(`${path}: ${data.error}`);
  return data;
};
const list = (rows: any[]) => rows.map((r) => r.status);
const step = (s: string) => console.log(`✔ ${s}`);

// Rounds go up one at a time, so start after the last one used. This can run again and again.
const round = Math.max(await chain.lastRound(programme.agencies.a.address), await chain.lastRound(programme.agencies.b.address)) + 1;
const csv = { a: (await call("a", "/sample")).csv as string, b: (await call("b", "/sample")).csv as string };
const wallets = Object.fromEntries([...parseCsv(csv.a), ...parseCsv(csv.b)].map((r) => [r.id!, r.walletAddress!]));
const deposit = { a: await chain.balance(programme.agencies.a.address), b: await chain.balance(programme.agencies.b.address) };
const before = await tokens(wallets["B-202"]!);

const a = await call("a", "/pay", { csv: csv.a, round });
assert.deepEqual(list(a.rows), Array(6).fill("paid"), JSON.stringify(a.rows));
link("Agency A pays six families", a.rows[0].txHash);
step("Agency A pays six families");
await assert.rejects(call("a", "/pay", { csv: csv.a, round: round + 2 }), /too far ahead/);
await assert.rejects(call("a", "/pay", { csv: csv.a, round: round + 2, confirmRound: true }), /too far ahead/);
step("Nobody can jump ahead to a round the other agency has not reached");

const b = await call("b", "/pay", { csv: csv.b, round });
assert.deepEqual(list(b.rows), ["paid", "held", "paid", "held", "check", "held", "paid"], JSON.stringify(b.rows));
assert.equal(await tokens(wallets["B-202"]!), before);
link("Agency B pays three, and three are held", b.rows[0].txHash);
step("Agency B: three paid, three held, one without an ID left for a person; held money has not moved");

const cases = (await call("b", `/reviews?round=${round}`)).filter((r: any) => r.iAmHolder);
const find = (id: string) => cases.find((c: any) => c.myCase.id === id);
const review = (side: Side, id: string, approve: boolean) =>
  call(side, "/review", { round, tag: find(id).tag, holder: find(id).holder, approve });

assert.equal((await review("b", "B-202", true)).status, "pending");
await assert.rejects(review("b", "B-202", true), /already approved/);
assert.equal(await tokens(wallets["B-202"]!), before);
const released = await review("a", "B-202", true);
assert.equal(released.status, "released");
assert.equal(await tokens(wallets["B-202"]!), before + parseAmount("200")!);
link("Both agencies allow a held payment", released.txHash);
step("One approval is not enough; two release the money to the family");

const declined = await review("a", "B-204", false);
assert.equal(declined.status, "declined");
link("A second payment is refused", declined.txHash);
await assert.rejects(review("b", "B-204", true), /already decided/);
step("One refusal stops the payment for good");

const spentB = deposit.b - await chain.balance(programme.agencies.b.address);
assert.equal(spentB, parseAmount("1000")!); // 200 + 240 + 160 paid, 200 released, 200 still held; the refused 240 came back
assert.equal(deposit.a - await chain.balance(programme.agencies.a.address), parseAmount("1280")!);
step("Balances add up on the ledger");

const again = await call("a", "/pay", { csv: csv.a, round });
assert.deepEqual(list(again.rows), Array(6).fill("repeat"));
step("Sending the same file again pays nobody");

// A wallet that never accepted the token must not stop the other family in the same file.
const [head] = csv.a.split("\n");
const cells = (id: string, wallet: string, national: string) => head!.trim().split(",").map((c) => ({ id, amount: "5", walletAddress: wallet, nationalId: national })[c]).join(",");
const mixed = await call("a", "/pay", { round: round + 1, csv: [head!.trim(), cells("X-1", Keypair.random().publicKey(), "0009990001"), cells("X-2", wallets["A-101"]!, "0009990002")].join("\n") });
assert.deepEqual(list(mixed.rows), ["unpayable", "paid"], JSON.stringify(mixed.rows));
step("A wallet that cannot receive money is skipped and reported; the rest are paid");

const held = await chain.balance(programme.agencies.b.address);
await call("b", "/withdraw", { amount: "50" });
assert.equal(await chain.balance(programme.agencies.b.address), held - parseAmount("50")!);
assert.equal(await tokens(programme.agencies.b.address), parseAmount("50")!);
await assert.rejects(call("b", "/deposit", { amount: "51" }), /does not hold that much/);
await call("b", "/deposit", { amount: "50" });
assert.equal(await chain.balance(programme.agencies.b.address), held);
step("An agency can take its money back and add it again");

// Both agencies pay the same family at the same moment.
const row = (id: string, side: Side) => { const [head, ...rows] = csv[side].trim().split("\n"); return `${head}\n${rows.find((r) => r.startsWith(id))}\n`; };
const race = await Promise.all([call("a", "/pay", { csv: row("A-102", "a"), round: round + 1 }), call("b", "/pay", { csv: row("B-202", "b"), round: round + 1 })]);
const outcomes = race.map((r) => r.rows[0]);
console.log("  race:", outcomes.map((o) => `${o.status}${o.note ? ` (${o.note})` : ""}`).join(" / "));
assert.deepEqual(list(outcomes).sort(), ["held", "paid"]);
step("Paid at the same moment by both: one goes through, the other is held");

const s = await chain.stats(round);
assert.deepEqual([s.paid_count, s.held_count, s.released_count, s.declined_count].map(Number), [9, 3, 1, 1]);
step("Public totals match");

console.log(`\nContract: ${NETWORK.explorer}/contract/${programme.contractId}\n\n| Step | Transaction |\n|---|---|\n${evidence.join("\n")}`);
