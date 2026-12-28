/** What a household code is tied to. Both agencies must use identical values. */
export interface Scope {
  /** Contract address, so codes from one programme mean nothing in another. */
  programme: string;
  round: number;
}

/**
 * Put a government ID into one standard form, so "00 1234-5678" and "0012345678" match.
 * Returns null when the ID is missing or unusable; such rows need a person to check them.
 */
export function normaliseId(raw: string | undefined): string | null {
  const id = (raw ?? "").normalize("NFKC").toUpperCase().replace(/[\s.\-\/_]/g, "");
  return /^[A-Z0-9]{6,20}$/.test(id) ? id : null;
}

/**
 * Put a phone number into one standard form, so "+1 (555) 010-0001" and "001 555 010 0001" match.
 * A number without a country code is refused, because guessing the country could match the wrong family.
 */
export function normalisePhone(raw: string | undefined): string | null {
  const phone = (raw ?? "").normalize("NFKC").replace(/[\s.\-\/()]/g, "").replace(/^00/, "+");
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

/** The "+" keeps a phone number from ever matching a government ID with the same digits. */
export function codeInput(id: string, scope: Scope): Uint8Array {
  return new TextEncoder().encode(["oncepaid-v1", scope.programme, scope.round, id].join("|"));
}
