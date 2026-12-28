import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { FakeChain } from "./fake-chain.ts";

const dir = process.env.ONCEPAID_DATA = mkdtempSync(join(tmpdir(), "oncepaid-"));
const { Agency, serve } = await import("../src/agency.ts");
const { newKeyPair } = await import("../src/codes.ts");
const { hex } = await import("../src/peer.ts");
type Side = "a" | "b";

const chain = new FakeChain();
const servers: Awaited<ReturnType<typeof serve>>[] = [];
const url = {} as Record<Side, string>;
const wire: string[] = []; // everything the agencies send each other

before(async () => {
  const keys = { a: Keypair.random(), b: Keypair.random() }, matching = { a: newKeyPair(), b: newKeyPair() };
  const info = (s: Side) => ({ name: s, address: keys[s].publicKey(), matchingKey: hex(matching[s].publicKey), url: "" });
  const programme = { contractId: "CTEST", tokenId: "T", assetCode: "TUSD", deployTx: "", issuer: "", agencies: { a: info("a"), b: info("b") } };
  for (const s of ["a", "b"] as const) {
    chain.balances.set(keys[s].publicKey(), 100_000_000_000n);
    const server = await serve(new Agency(s, programme, { stellar: keys[s].secret(), matching: hex(matching[s].secretKey) }, chain.as()), 0);
    servers.push(server);
    programme.agencies[s].url = url[s] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const real = globalThis.fetch;
  globalThis.fetch = async (to, init) => {
    const res = await real(to, init);
    if (String(to).endsWith("/peer/evaluate")) wire.push(String(init?.body), await res.clone().text());
    return res;
  };
});
after(() => { servers.forEach((s) => s.close()); rmSync(dir, { recursive: true }); });

const call = async (side: Side, path: string, body?: object) => {
  const res = await fetch(url[side] + path, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    headers: { "content-type": "application/json", "x-oncepaid": "staff" } });
  return { code: res.status, body: await res.json() as any };
};
const wallet = Keypair.random().publicKey();
const file = (...rows: [string, string, number][]) =>
  ["id,amount,walletAddress,nationalId", ...rows.map(([id, n, amount]) => `${id},${amount},${wallet},${n}`)].join("\n");
const statuses = (r: { body: any }) => r.body.rows.map((x: any) => x.status);

test("one family on two lists: one payment, one hold, both must agree", async () => {
  const a = await call("a", "/pay", { round: 1, csv: file(["A1", "0001112223", 100], ["A2", "0001112224", 100]) });
  assert.deepEqual(statuses(a), ["paid", "paid"]);
  const b = await call("b", "/pay", { round: 1, csv: file(["B1", "000-111 2224", 80], ["B2", "0001119999", 80], ["B3", "", 80]) });
  assert.deepEqual(statuses(b), ["held", "paid", "check"]);

  const seenByA = (await call("a", "/reviews?round=1")).body, seenByB = (await call("b", "/reviews?round=1")).body;
  assert.equal(seenByA[0].myCase.id, "A2");
  assert.equal(seenByB[0].myCase.id, "B1");
  const { tag, holder } = seenByB[0];
  assert.equal((await call("b", "/review", { round: 1, tag, holder, approve: true })).body.status, "pending");
  assert.equal((await call("a", "/review", { round: 1, tag, holder, approve: true })).body.status, "released");
});

test("sending the same file again pays nobody, and next round starts fresh", async () => {
  const csv = file(["A1", "0001112223", 100], ["A2", "0001112224", 100]);
  assert.deepEqual(statuses(await call("a", "/pay", { round: 1, csv })), ["repeat", "repeat"]);
  assert.equal((await call("a", "/results?round=1")).body[0].status, "paid"); // a repeat does not erase the real result
  assert.deepEqual(statuses(await call("b", "/pay", { round: 2, csv })), ["paid", "paid"]);
});

test("IDs never leave the agency that holds them", () => {
  assert.ok(wire.length >= 6);
  for (const id of ["0001112223", "0001112224", "0001119999", "A1", "B1"]) {
    assert.ok(!wire.some((m) => m.includes(`"${id}"`) || (id.length > 2 && m.includes(id))));
  }
  for (const s of ["a", "b"]) assert.doesNotMatch(readFileSync(join(dir, s, "cases.json"), "utf8"), /000111/);
});

test("a file paid through another system is split into safe and duplicate", async () => {
  const csv = "phone,id,amount,verification\n+1,1,50,0001112223\n+2,2,50,0007770001\n";
  await call("a", "/pay", { round: 3, csv: file(["A1", "0001112223", 100]) });
  const { body } = await call("b", "/reserve", { round: 3, csv, idColumn: "verification" });
  assert.deepEqual(statuses({ body }), ["duplicate", "recorded"]);
  assert.equal(body.clean, "phone,id,amount,verification\n+2,2,50,0007770001\n");
});

test("when the network fails halfway, paid rows are kept and the rest can be sent again", async () => {
  const csv = file(...Array.from({ length: 25 }, (_, i): [string, string, number] => [`H${i}`, `00055500${String(i).padStart(2, "0")}`, 10]));
  chain.failAfter = 1;
  const first = await call("a", "/pay", { round: 4, csv });
  chain.failAfter = Infinity;
  assert.deepEqual([statuses(first).filter((s: string) => s === "paid").length, statuses(first).at(-1)], [20, "not sent"]);
  const again = statuses(await call("a", "/pay", { round: 4, csv }));
  assert.deepEqual([again.filter((s: string) => s === "repeat").length, again.filter((s: string) => s === "paid").length], [20, 5]);
});

test("a wallet that cannot receive money is reported, and can be paid once fixed", async () => {
  const csv = file(["A9", "0008880001", 30]);
  chain.closed.add(wallet);
  const first = await call("a", "/pay", { round: 5, csv, confirmRound: true });
  assert.deepEqual(statuses(first), ["unpayable"]);
  assert.match(first.body.rows[0].note, /Nothing was sent/);
  assert.deepEqual((await call("a", "/results?round=5")).body, []);
  chain.closed.clear();
  assert.deepEqual(statuses(await call("a", "/pay", { round: 5, csv, confirmRound: true })), ["paid"]);
});

test("agencies on different rounds are warned before money moves", async () => {
  // Agency A has reached round 5 and agency B round 3.
  const csv = file(["B1", "0003330001", 10]);
  const behind = await call("b", "/pay", { round: 2, csv });
  assert.deepEqual([behind.code, behind.body.confirm, behind.body.partnerRound], [409, true, 5]);
  assert.match(behind.body.error, /already on round 5/);
  assert.match((await call("a", "/pay", { round: 6, csv })).body.error, /still on round 3/);
  assert.equal((await call("b", "/results?round=2")).body.some((r: any) => r.id === "B1" && r.amount === "10"), false);
  assert.deepEqual(statuses(await call("b", "/pay", { round: 2, csv, confirmRound: true })), ["paid"]);
  assert.match((await call("b", "/pay", { round: 7, csv, confirmRound: true })).body.error, /next round is 6/);
  assert.match((await call("b", "/pay", { round: 9, csv })).body.error, /next round is 6/);
  assert.deepEqual((await call("b", "/rounds")).body, { mine: 3, partner: 5 });
  assert.deepEqual(statuses(await call("b", "/pay", { round: 6, csv })), ["paid"]);
});

test("a hosted copy that forgot its notes rebuilds them from the ledger, and has a spending cap", async () => {
  const { memory } = await import("../src/config.ts");
  const keys = { a: Keypair.random(), b: Keypair.random() }, matching = { a: newKeyPair(), b: newKeyPair() }, ledger = new FakeChain();
  const info = (s: Side) => ({ name: s, address: keys[s].publicKey(), matchingKey: hex(matching[s].publicKey), url: "http://unused" });
  const programme = { contractId: "CTEST", tokenId: "T", assetCode: "TUSD", deployTx: "", issuer: "", agencies: { a: info("a"), b: info("b") } };
  const samples = { a: file(["A1", "0001112224", 100]), b: file(["B1", "0001112224", 80], ["B2", "0001119999", 80]) };
  const boot = () => {
    const pair = {} as Record<Side, InstanceType<typeof Agency>>;
    for (const s of ["a", "b"] as const) pair[s] = new Agency(s, programme, { stellar: keys[s].secret(), matching: hex(matching[s].secretKey) }, ledger.as(),
      { store: memory(samples[s]), rebuild: true, cap: 5_000_000_000n, post: async (_, init) => Response.json(pair[s === "a" ? "b" : "a"].evaluate(JSON.parse(String(init.body)))) });
    return pair;
  };
  const first = boot();
  await first.a.pay(samples.a, 1); await first.b.pay(samples.b, 1);
  const second = boot();
  assert.deepEqual((await second.b.results(1)).map((r) => [r.id, r.status]).sort(), [["B1", "held"], ["B2", "paid"]]);
  assert.equal((await second.a.reviews(1))[0]!.myCase!.id, "A1");
  await assert.rejects(second.a.pay(file(["A1", "0001112224", 501]), 1), /at most 500/);
});

test("an agency can add and take back its own money", async () => {
  const left = async () => Number((await call("b", "/summary")).body.balance);
  const start = await left();
  assert.equal((await call("b", "/withdraw", { amount: "40.5" })).code, 200);
  assert.equal(await left(), start - 40.5);
  await call("b", "/deposit", { amount: "40.5" });
  assert.equal(await left(), start);
  for (const amount of ["", "0", "-5", "abc"]) assert.match((await call("b", "/withdraw", { amount })).body.error, /above zero/);
  assert.match((await call("b", "/withdraw", { amount: "99999999" })).body.error, /Not enough/);
});

test("staff routes refuse calls that other websites could trigger", async () => {
  assert.equal((await fetch(`${url.a}/summary`)).status, 403);
  assert.equal((await fetch(`${url.a}/pay`, { method: "POST", body: "{}" })).status, 415);
  assert.match((await call("a", "/pay", { round: 0, csv: "" })).body.error, /round/);
  assert.match((await call("a", "/peer/evaluate", { points: [] })).body.error, /partner/);
});
