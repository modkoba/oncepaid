/**
 * Private household codes that need two agencies' keys.
 *
 * code = H(id, id_point * keyA * keyB). The asking agency scrambles ("blinds") the ID
 * and applies its own key before anything leaves the building. The other agency applies its key
 * to a random-looking point and proves it used the key it published.
 *
 * This chains the verifiable OPRF from RFC 9497 (ristretto255-SHA512). The curve and proof
 * code is all from @noble/curves; nothing here does its own curve maths.
 */
import { ristretto255_oprf } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";

const { voprf } = ristretto255_oprf;

export interface KeyPair { secretKey: Uint8Array; publicKey: Uint8Array }
export interface Evaluation { points: Uint8Array[]; proof: Uint8Array }
export type AskPeer = (points: Uint8Array[]) => Promise<Evaluation>;

export const newKeyPair = (): KeyPair => voprf.generateKeyPair();

/** Apply one agency's key to scrambled points, with proof that the right key was used. */
export function applyKey(key: KeyPair, points: Uint8Array[]): Evaluation {
  const { evaluated, proof } = voprf.blindEvaluateBatch(key.secretKey, key.publicKey, points);
  return { points: evaluated, proof };
}

/** Compute 32-byte codes for `inputs`. Throws if the other agency's proof is wrong. */
export async function householdCodes(
  inputs: Uint8Array[], own: KeyPair, peerPublicKey: Uint8Array, askPeer: AskPeer,
): Promise<Uint8Array[]> {
  if (inputs.length === 0) return [];
  const blinded = inputs.map((input) => ({ input, ...voprf.blind(input) }));
  const halfway = applyKey(own, blinded.map((b) => b.blinded)).points;
  const reply = await askPeer(halfway);
  if (reply.points.length !== inputs.length) throw new Error("The other agency sent an incomplete reply");
  const items = blinded.map(({ input, blind }, i) => ({
    input, blind, blinded: halfway[i]!, evaluated: reply.points[i]!,
  }));
  return voprf.finalizeBatch(items, peerPublicKey, reply.proof).map((out) => sha256(out));
}
