import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { applyKey, householdCodes, newKeyPair, type KeyPair } from "../src/codes.ts";
import { parseCsv, toCsv } from "../src/csv.ts";
import { codeInput, normaliseId, normalisePhone } from "../src/ids.ts";
import { formatAmount, parseAmount, readPayoutFile } from "../src/payouts.ts";

const a = newKeyPair(), b = newKeyPair();
const scope = { programme: "C-TEST", round: 1 };
const hex = (u: Uint8Array) => Buffer.from(u).toString("hex");
const codes = async (ids: string[], own: KeyPair, peer: KeyPair, s = scope) =>
  (await householdCodes(ids.map((id) => codeInput(id, s)), own, peer.publicKey, async (p) => applyKey(peer, p))).map(hex);

test("both agencies get the same code for the same household", async () => {
  const [fromA, fromB] = [await codes(["0012345678", "0099999999"], a, b), await codes(["0012345678"], b, a)];
  assert.equal(fromA[0], fromB[0]);
  assert.notEqual(fromA[0], fromA[1]);
});

test("codes change with the round and the programme", async () => {
  const [base] = await codes(["0012345678"], a, b);
  assert.notEqual((await codes(["0012345678"], a, b, { ...scope, round: 2 }))[0], base);
  assert.notEqual((await codes(["0012345678"], a, b, { ...scope, programme: "C-OTHER" }))[0], base);
});

test("an agency cannot make a code without the other's key", async () => {
  const [real] = await codes(["0012345678"], a, b);
  assert.notEqual((await codes(["0012345678"], a, a))[0], real);
});

test("the same ID looks different every time it is sent", async () => {
  const sent: string[] = [];
  const input = [codeInput("0012345678", scope)];
  for (let i = 0; i < 2; i++) {
    await householdCodes(input, a, b.publicKey, async (p) => { sent.push(hex(p[0]!)); return applyKey(b, p); });
  }
  assert.notEqual(sent[0], sent[1]);
});

test("a wrong key or a tampered reply is caught", async () => {
  const input = [codeInput("0012345678", scope), codeInput("0012345679", scope)];
  const wrong = newKeyPair();
  await assert.rejects(householdCodes(input, a, b.publicKey, async (p) => applyKey(wrong, p)));
  await assert.rejects(householdCodes(input, a, b.publicKey, async (p) => {
    const r = applyKey(b, p);
    return { ...r, points: [r.points[1]!, r.points[0]!] };
  }));
  await assert.rejects(householdCodes(input, a, b.publicKey, async (p) => applyKey(b, p.slice(1))), /incomplete/);
});

test("IDs written differently still match; unusable IDs are refused", () => {
  assert.equal(normaliseId(" 00 1234-5678 "), "0012345678");
  assert.equal(normaliseId("ab.123/456"), "AB123456");
  assert.equal(normaliseId("００１２３４５６７８"), "0012345678");
  for (const bad of ["", undefined, "12", "n/a", "x".repeat(21)]) assert.equal(normaliseId(bad), null);
});

test("phone numbers written differently match, but never without a country code", () => {
  for (const same of ["+1 (555) 010-0001", "001 555 010 0001", "+15550100001", "\uFF0B1-555.010.0001"]) assert.equal(normalisePhone(same), "+15550100001");
  for (const bad of ["", undefined, "555 010 0001", "05550100001", "+0555010000", "+1555", "phone"]) assert.equal(normalisePhone(bad), null);
  assert.notDeepEqual(codeInput(normalisePhone("+15550100001")!, scope), codeInput(normaliseId("15550100001")!, scope));
});

test("a file can be matched by phone number", () => {
  const rows = readPayoutFile("id,amount,phone\n1,5,+1 555 010 0001\n2,5,0015550100001\n3,5,5550100001\n", { idColumn: "phone", needWallet: false });
  assert.deepEqual(rows.map((r) => r.problem), [null, "Same phone appears earlier in this file", "No usable phone number with a country code"]);
});

test("amounts are exact", () => {
  assert.equal(parseAmount("220.5"), 2_205_000_000n);
  for (const bad of ["0", "-5", "1e3", "1.12345678", "", "1,000"]) assert.equal(parseAmount(bad), null);
  assert.equal(formatAmount(2_205_000_000n), "220.50");
  assert.equal(formatAmount(1n), "0.0000001");
});

test("CSV survives a round trip and reports broken files", () => {
  const rows = [{ id: "1", note: 'say "hi", ok' }, { id: "2", note: "" }];
  assert.deepEqual(parseCsv(toCsv(["id", "note"], rows)), rows);
  assert.throws(() => parseCsv("a,b\n1\n"), /Row 1/);
  assert.throws(() => parseCsv('a\n"open'), /unclosed/);
});

test("rows that need a person are flagged, not dropped", () => {
  const w = Keypair.random().publicKey();
  const file = `id,amount,walletAddress,nationalId\n1,10,${w},0012345678\n2,10,${w},00-1234-5678\n3,10,${w},\n4,x,${w},0012345670\n5,10,nope,0012345671\n`;
  const rows = readPayoutFile(file, { needWallet: true });
  assert.deepEqual(rows.map((r) => r.problem), [
    null, "Same ID appears earlier in this file", "No usable government ID", "The amount is not valid", "The wallet address is not valid",
  ]);
  assert.throws(() => readPayoutFile("id,amount\n1,1\n", { needWallet: false }), /nationalId/);
});
