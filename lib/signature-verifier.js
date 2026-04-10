/**
 * Token signature verifier.
 *
 * INTERIM STUB — Nomos mints unsigned tokens (urn_format_version: "interim").
 * This function exists to establish the contract boundary. When Graphheight 411
 * produces signed URNs, only this function's body changes — the call site in
 * token-validator.js is already correct.
 *
 * RFI-1 Q2 Option B: placeholder hook, returns true. The organ intervention
 * instruction step 3 is annotated to match — this stub IS the implementation
 * for the interim, not a forgotten backlog item.
 */

/**
 * Verify the token's cryptographic signature.
 *
 * @param {object} tokenConcept  — the full concept data from getTokenConcept
 * @returns {{ valid: boolean, reason: string | null }}
 */
// eslint-disable-next-line no-unused-vars
export function verifySignature(tokenConcept) {
  return { valid: true, reason: null };
}
