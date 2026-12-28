/** Packs the demo's throwaway testnet keys into one line for the hosted demo. Pipe it; do not paste it anywhere public. */
import { readFileSync } from "node:fs";
import { paths, readJson, type Programme, type Secrets, type Side } from "../src/config.ts";
import type { Bundle } from "../src/hosted.ts";

const programme = readJson<Programme>(paths.programme);
if (!programme) throw new Error("Run `npm run setup` first");
const both = <T>(get: (s: Side) => T): Record<Side, T> => ({ a: get("a"), b: get("b") });
const bundle: Bundle = { programme, secrets: both((s) => readJson<Secrets>(paths.secrets(s))!), samples: both((s) => readFileSync(paths.sample(s), "utf8")) };
process.stdout.write(Buffer.from(JSON.stringify(bundle)).toString("base64"));
