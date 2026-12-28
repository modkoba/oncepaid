/** Starts the whole demo: sets up testnet the first time, then two agency servers and one web page. */
import { fork } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { Chain } from "./chain.ts";
import { paths, readJson, type Programme, type Side } from "./config.ts";
import { setup } from "./setup.ts";
import { json, site, type Site } from "./site.ts";

const PORT = Number(process.env.PORT ?? 4000);
/** Only this computer can connect unless HOST says otherwise. Set HOST=0.0.0.0 on a web host. */
const HOST = process.env.HOST ?? "127.0.0.1";
const MAX_BODY = 5_000_000;

const programme = readJson<Programme>(paths.programme) ?? await setup();
const chain = await Chain.connect(programme.contractId);

for (const side of ["a", "b"] satisfies Side[]) {
  const child = fork(join(import.meta.dirname, "agency.ts"), [side], { execArgv: process.execArgv });
  child.on("exit", (code) => {
    console.error(`Agency ${side.toUpperCase()} stopped`);
    process.exit(code || 1);
  });
  process.on("exit", () => child.kill());
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));

/** Both agencies share one page in the demo. In real use each agency opens only its own server. */
const forward: Site["forward"] = async (side, path, req, res) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > MAX_BODY) return json(res, 413, { error: "The file is too large" });
    chunks.push(c);
  }
  const reply = await fetch(programme.agencies[side].url + path, {
    method: req.method!,
    headers: { "content-type": req.headers["content-type"] ?? "", "x-oncepaid": String(req.headers["x-oncepaid"] ?? "") },
    ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
  }).catch(() => null);
  if (!reply) return json(res, 502, { error: "This agency's server is still starting or has stopped" });
  res.writeHead(reply.status, { "content-type": "application/json", "cache-control": "no-store" }).end(await reply.text());
};

createServer(site({ programme, chain, sides: ["a", "b"], forward }))
  .listen(PORT, HOST, () => console.log(`Open http://localhost:${PORT}`));
