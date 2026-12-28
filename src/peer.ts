/** The one message agencies exchange: "apply your key to these scrambled points". */
import { Keypair } from "@stellar/stellar-sdk";
import { sha256 } from "@noble/hashes/sha2.js";
import type { AskPeer, Evaluation } from "./codes.ts";

const MAX_AGE_MS = 60_000;
export const MAX_POINTS = 1_000;

export interface SignedRequest { from: string; to: string; time: number; points: string[]; signature: string }

const digest = (r: Omit<SignedRequest, "signature">) =>
  Buffer.from(sha256(new TextEncoder().encode(JSON.stringify(["oncepaid-evaluate", r.from, r.to, r.time, r.points]))));
export const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const point = (s: unknown): Uint8Array => {
  if (typeof s !== "string" || !/^[0-9a-f]{64}$/.test(s)) throw new Error("Bad point");
  return Uint8Array.from(Buffer.from(s, "hex"));
};

export function signRequest(key: Keypair, to: string, points: Uint8Array[], time = Date.now()): SignedRequest {
  const body = { from: key.publicKey(), to, time, points: points.map(hex) };
  return { ...body, signature: Buffer.from(key.sign(digest(body))).toString("base64") };
}

/** Checks the sender, the addressee and the age of a request, then returns its points. */
export function openRequest(r: SignedRequest, me: string, peer: string, now = Date.now()): Uint8Array[] {
  if (r?.from !== peer || r.to !== me) throw new Error("Request is not from the partner agency");
  if (typeof r.time !== "number" || Math.abs(now - r.time) > MAX_AGE_MS) throw new Error("Request is too old");
  if (!Array.isArray(r.points) || r.points.length === 0 || r.points.length > MAX_POINTS) throw new Error("Bad request size");
  const { signature, ...body } = r;
  if (!Keypair.fromPublicKey(peer).verify(digest(body), Buffer.from(String(signature), "base64"))) {
    throw new Error("Bad signature");
  }
  return r.points.map(point);
}

/** How a request reaches the other agency. The hosted demo runs both agencies together and swaps this out. */
export type Post = (url: string, init: RequestInit) => Promise<Response>;

/** Ask the other agency over HTTP. */
export const askOver = (url: string, key: Keypair, peer: string, post: Post = (u, i) => fetch(u, i)): AskPeer => async (points): Promise<Evaluation> => {
  const res = await post(`${url}/peer/evaluate`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(signRequest(key, peer, points)), signal: AbortSignal.timeout(30_000),
  }).catch(() => { throw new Error("The other agency's server is not reachable. Nothing was paid"); });
  const body = await res.json() as { points: string[]; proof: string; error?: string };
  if (!res.ok) throw new Error(`The other agency refused: ${body.error}`);
  return { points: body.points.map(point), proof: Uint8Array.from(Buffer.from(body.proof, "hex")) };
};

/** Caps how many households the partner can ask about per day, so it cannot guess its way through all IDs. */
export class DailyLimit {
  readonly max: number;
  private readonly save: ((s: object) => void) | undefined;
  private day = "";
  private used = 0;
  constructor(max: number, saved?: { day: string; used: number }, save?: (s: object) => void) {
    this.max = max;
    this.save = save;
    if (saved) ({ day: this.day, used: this.used } = saved);
  }
  take(n: number, now = new Date()) {
    const day = now.toISOString().slice(0, 10);
    if (day !== this.day) { this.day = day; this.used = 0; }
    if (this.used + n > this.max) throw new Error(`Daily limit of ${this.max} household checks reached`);
    this.used += n;
    this.save?.({ day: this.day, used: this.used });
  }
}
