/** Builds the demo for Vercel into .vercel/output: web pages as static files, everything else as one function. */
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { FILES, PAGE_POLICY } from "../src/site.ts";

const root = join(import.meta.dirname, ".."), out = join(root, ".vercel", "output"), fn = join(out, "functions", "app.func");
const write = (path: string, body: object) => writeFileSync(path, JSON.stringify(body, null, 2));

rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });
for (const [file] of Object.values(FILES)) cpSync(join(root, "web", file), join(out, "static", file));
await build({
  entryPoints: [join(root, "src", "hosted.ts")], outfile: join(fn, "index.mjs"), bundle: true, platform: "node", format: "esm", target: "node24",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' }, logLevel: "warning",
});
write(join(fn, ".vc-config.json"), { runtime: "nodejs24.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false,
  maxDuration: 60, environment: { ONCEPAID_DAILY_CHECKS: "100000" } });
write(join(out, "config.json"), {
  version: 3,
  overrides: { "demo.html": { path: "demo", contentType: "text/html; charset=utf-8" } },
  routes: [
    { src: "/.*", headers: { "content-security-policy": PAGE_POLICY, "x-content-type-options": "nosniff" }, continue: true },
    { handle: "filesystem" },
    { src: "/.*", dest: "/app" },
  ],
});
console.log("Built .vercel/output");
