import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { DailyLimit, openRequest, signRequest } from "../src/peer.ts";

const a = Keypair.random(), b = Keypair.random(), stranger = Keypair.random();
const points = [new Uint8Array(32).fill(1)];
const [A, B] = [a.publicKey(), b.publicKey()];

test("a signed request from the partner opens", () => {
  assert.deepEqual(openRequest(signRequest(a, B, points), B, A), points);
});

test("strangers, wrong addressees, old and altered requests are refused", () => {
  assert.throws(() => openRequest(signRequest(stranger, B, points), B, A), /partner/);
  assert.throws(() => openRequest({ ...signRequest(stranger, B, points), from: A }, B, A), /signature/);
  assert.throws(() => openRequest(signRequest(a, stranger.publicKey(), points), B, A), /partner/);
  assert.throws(() => openRequest(signRequest(a, B, points, Date.now() - 61_000), B, A), /old/);
  assert.throws(() => openRequest({ ...signRequest(a, B, points), points: ["02".repeat(32)] }, B, A), /signature/);
  assert.throws(() => openRequest(signRequest(a, B, []), B, A), /size/);
});

test("the daily limit stops guessing and resets the next day", () => {
  const limit = new DailyLimit(10);
  const day = new Date("2026-12-23T10:00:00Z");
  limit.take(10, day);
  assert.throws(() => limit.take(1, day), /limit/);
  limit.take(1, new Date("2026-12-24T00:00:00Z"));
});
