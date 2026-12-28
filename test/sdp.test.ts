import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv } from "../src/csv.ts";
import { readPayoutFile } from "../src/payouts.ts";
import { splitFile } from "../src/sdp.ts";

const FILE = `phone,id,amount,verification,paymentID
+15550100001,1,50,AB123456,p1
+15550100002,2,60.5,AB123457,"p,2"
+15550100003,3,70,,p3
`;

test("a Stellar payout file splits into a safe file and one for people to check", () => {
  const rows = readPayoutFile(FILE, { idColumn: "verification", needWallet: false });
  const { clean, review } = splitFile(rows, rows.map((r, i) => ({
    id: r.id, amount: "", status: ["duplicate", "recorded", "check"][i]!, ...(r.problem ? { note: r.problem } : {}),
  })));
  assert.equal(clean, `phone,id,amount,verification,paymentID\n+15550100002,2,60.5,AB123457,"p,2"\n`);
  assert.deepEqual(parseCsv(review).map((r) => [r.id, r.reason]), [
    ["1", "Another agency already helped this household this round"], ["3", "No usable government ID"],
  ]);
});
