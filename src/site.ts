/** The web pages and the public, read-only facts behind them. Staff requests go to the agency they are for. */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { NETWORK, type Chain } from "./chain.ts";
import type { Programme, Side } from "./config.ts";
import { formatAmount } from "./payouts.ts";

const WEB = join(import.meta.dirname, "..", "web");
export const PAGE_POLICY = "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'";
/** Address -> file in web/ and its type. */
export const FILES: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html"], "/landing.js": ["landing.js", "text/javascript"], "/landing.css": ["landing.css", "text/css"],
  "/boot.js": ["boot.js", "text/javascript"],
  "/demo": ["demo.html", "text/html"], "/demo.js": ["demo.js", "text/javascript"], "/demo.css": ["demo.css", "text/css"],
  "/logo.svg": ["logo.svg", "image/svg+xml"],
  "/fonts/newsreader.woff2": ["fonts/newsreader.woff2", "font/woff2"], "/fonts/instrument-sans.woff2": ["fonts/instrument-sans.woff2", "font/woff2"],
};

export interface Site {
  programme: Programme;
  /** Reads the public ledger, so it needs no key. */
  chain: Chain;
  /** The agencies this copy speaks for: both in the demo, one in real use. */
  sides: Side[];
  forward: (side: Side, path: string, req: IncomingMessage, res: ServerResponse) => Promise<unknown>;
}

export const json = (res: ServerResponse, code: number, body: object) =>
  void res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));

export function site({ programme, chain, sides, forward }: Site) {
  const { agencies, contractId, assetCode } = programme;

  async function report(round: number) {
    const stats = await chain.stats(round);
    return Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, k.endsWith("_total") ? formatAmount(BigInt(v)) : Number(v)]));
  }
  async function rounds() {
    const [a, b] = await Promise.all([chain.lastRound(agencies.a.address), chain.lastRound(agencies.b.address)]);
    return { a, b, next: Math.max(a, b) + 1 };
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url!, "http://localhost");
      const staff = /^\/(a|b)(\/(?!peer)[a-z]+)$/.exec(url.pathname);
      if (staff && sides.includes(staff[1] as Side)) return void await forward(staff[1] as Side, staff[2] + url.search, req, res);
      if (req.method !== "GET") return json(res, 405, { error: "Not allowed" });
      switch (url.pathname) {
        case "/programme": return json(res, 200, { contractId, assetCode, sides, explorer: NETWORK.explorer,
          agencies: { a: { name: agencies.a.name, address: agencies.a.address }, b: { name: agencies.b.name, address: agencies.b.address } } });
        case "/rounds": return json(res, 200, await rounds());
        case "/report": {
          const round = Number(url.searchParams.get("round"));
          if (!Number.isInteger(round) || round < 1) return json(res, 400, { error: "Bad round" });
          return json(res, 200, await report(round));
        }
      }
      const file = FILES[url.pathname];
      if (!file) return json(res, 404, { error: "Not found" });
      res.writeHead(200, { "content-type": file[1].startsWith("text/") ? `${file[1]}; charset=utf-8` : file[1], "cache-control": "no-cache",
        "content-security-policy": PAGE_POLICY }).end(readFileSync(join(WEB, file[0])));
    } catch (e) {
      json(res, 500, { error: (e as Error).message });
    }
  };
}
