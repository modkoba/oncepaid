/**
 * The demo as one web function, for hosts such as Vercel that keep no program running and no files.
 * Both agencies live in the same process here; their messages are still signed, scrambled and proved.
 * ONCEPAID_DEMO holds the throwaway testnet keys. Make it with `npm run hosted-secret`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Keypair } from "@stellar/stellar-sdk";
import { Agency, handler } from "./agency.ts";
import { Chain } from "./chain.ts";
import { memory, type Programme, type Secrets, type Side } from "./config.ts";
import type { Post } from "./peer.ts";
import { json, site } from "./site.ts";

export interface Bundle { programme: Programme; secrets: Record<Side, Secrets>; samples: Record<Side, string> }

async function start() {
  if (!process.env.ONCEPAID_DEMO) throw new Error("ONCEPAID_DEMO is not set");
  const { programme, secrets, samples } = JSON.parse(Buffer.from(process.env.ONCEPAID_DEMO, "base64").toString()) as Bundle;
  const agencies = {} as Record<Side, Agency>;
  const post = (to: Side): Post => async (_, init) => {
    try { return Response.json(agencies[to].evaluate(JSON.parse(String(init.body)))); }
    catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
  };
  await Promise.all((["a", "b"] as const).map(async (side) => {
    const chain = await Chain.connect(programme.contractId, Keypair.fromSecret(secrets[side].stellar));
    agencies[side] = new Agency(side, programme, secrets[side], chain,
      { store: memory(samples[side]), post: post(side === "a" ? "b" : "a"), rebuild: true, cap: 50_000_000_000n });
  }));
  return site({
    programme, chain: await Chain.connect(programme.contractId), sides: ["a", "b"],
    forward: (side, path, req, res) => { req.url = path; return handler(agencies[side], { staff: true })(req, res); },
  });
}

let ready: ReturnType<typeof start> | undefined;
export default async function (req: IncomingMessage, res: ServerResponse) {
  try {
    ready ??= start();
    await (await ready)(req, res);
  } catch (e) {
    ready = undefined; // try again on the next visit
    console.error(e);
    json(res, 503, { error: "The demo could not start. Try again in a minute" });
  }
}
