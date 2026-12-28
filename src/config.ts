import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const DEMO_DIR = process.env.ONCEPAID_DATA ?? join(import.meta.dirname, "..", ".demo");
export type Side = "a" | "b";

/** Public details both agencies share. Safe to publish. */
export interface Programme {
  contractId: string;
  tokenId: string;
  assetCode: string;
  deployTx: string;
  /** Who issues the test money. */
  issuer: string;
  /** Test money waiting for the second agency, when it joins from its own computer. */
  gift?: string;
  agencies: Record<Side, { name: string; address: string; matchingKey: string; url: string }>;
}
/** One agency's own secrets. Never shared with the other side. */
export interface Secrets { stellar: string; matching: string }

/** Where one agency keeps its own files, such as `cases` and `limit`. */
export interface Store { get<T>(name: string): T | undefined; set(name: string, value: object): void; sample(): string }
export const folder = (dir: string): Store => ({
  get: (name) => readJson(join(dir, `${name}.json`)),
  set: (name, value) => writePrivate(join(dir, `${name}.json`), value),
  sample: () => readFileSync(join(dir, "payouts.csv"), "utf8"),
});
/** For the hosted demo, which has no disk of its own. */
export function memory(sample: string): Store {
  const kept = new Map<string, object>();
  return { get: <T>(name: string) => kept.get(name) as T | undefined, set: (name, value) => void kept.set(name, value), sample: () => sample };
}

export const paths = {
  programme: join(DEMO_DIR, "programme.json"),
  secrets: (s: Side) => join(DEMO_DIR, s, "secrets.json"),
  agency: (s: Side) => join(DEMO_DIR, s),
  sample: (s: Side) => join(DEMO_DIR, s, "payouts.csv"),
};

export const readJson = <T>(path: string): T | undefined =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as T : undefined;

export function writePrivate(path: string, content: string | object) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
}
