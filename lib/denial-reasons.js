/**
 * Cerberus Denial Reason Taxonomy.
 *
 * Every DENY path in Cerberus uses one of these constants. New denial paths
 * MUST add a constant here and a row to the severity + category tables below.
 * Default = DENY — if a new failure mode is discovered, it becomes a new
 * constant here, never an ad-hoc string.
 *
 * This module is the single source of truth for denial reasons. Both the
 * token validator (relay c0m-1) and the execution engine (relay c0m-3)
 * import DENIAL from here. Relay 4 is the formalization — it does not add
 * new denial paths, only guarantees all existing ones pass through the
 * central taxonomy, counter, and broadcaster.
 *
 * Severity classes (for operational triage):
 *   error     — expected failure mode, log and return to caller
 *   critical  — potential governance violation or infrastructure break,
 *               also notified to Vigil (via Spine broadcast + severity field)
 *
 * Category groups the reasons for introspection counters:
 *   precondition   — pre-pipeline envelope checks (ATM envelope shape)
 *   validation     — 6-step token validation pipeline
 *   execution      — post-validation execution preconditions
 *   infrastructure — downstream dependency unreachable
 */

export const DENIAL = Object.freeze({
  // --- Pre-pipeline preconditions ---
  SOURCE_ORGAN_INVALID:          'SOURCE_ORGAN_INVALID',         // ATM did not come from Thalamus
  TOKEN_MISSING:                 'TOKEN_MISSING',                // ATM had no token_urn

  // --- 6-step validation pipeline ---
  TOKEN_NOT_FOUND:               'TOKEN_NOT_FOUND',              // Step 1 — concept not in Graph
  TOKEN_SPENT:                   'TOKEN_SPENT',                  // Step 2 — replay attempt
  TOKEN_SIGNATURE_INVALID:       'TOKEN_SIGNATURE_INVALID',      // Step 3 — tampering (stub in interim)
  TOKEN_EXPIRED:                 'TOKEN_EXPIRED',                // Step 4 — TTL exceeded
  TOKEN_SCOPE_MISMATCH_TARGETS:  'TOKEN_SCOPE_MISMATCH_TARGETS', // Step 5a — targets not in scope
  TOKEN_SCOPE_MISMATCH_ACTIONS:  'TOKEN_SCOPE_MISMATCH_ACTIONS', // Step 5b — action not allowed
  CONDITIONS_NOT_MET:            'CONDITIONS_NOT_MET',           // Step 6 — condition check failed

  // --- Execution preconditions ---
  CREDENTIAL_UNAVAILABLE:        'CREDENTIAL_UNAVAILABLE',       // Keychain miss or rotation in progress
  UNKNOWN_ACTION_TYPE:           'UNKNOWN_ACTION_TYPE',          // executor map misconfiguration

  // --- Infrastructure ---
  GRAPHHEIGHT_UNREACHABLE:       'GRAPHHEIGHT_UNREACHABLE',      // Graph HTTP error at any step
});

/**
 * Severity by reason. Used for operational triage and Vigil notification.
 * Every DENIAL key must have a matching severity (verified in tests).
 */
export const DENIAL_SEVERITY = Object.freeze({
  SOURCE_ORGAN_INVALID:          'critical', // Someone bypassed Thalamus — potential governance violation
  TOKEN_MISSING:                 'error',
  TOKEN_NOT_FOUND:               'error',
  TOKEN_SPENT:                   'error',    // Normal replay-protection outcome, not pathological
  TOKEN_SIGNATURE_INVALID:       'critical', // Tampering — Vigil alert
  TOKEN_EXPIRED:                 'error',
  TOKEN_SCOPE_MISMATCH_TARGETS:  'error',
  TOKEN_SCOPE_MISMATCH_ACTIONS:  'error',
  CONDITIONS_NOT_MET:            'error',
  CREDENTIAL_UNAVAILABLE:        'critical', // Cerberus cannot do its job — Vigil alert
  UNKNOWN_ACTION_TYPE:           'critical', // Configuration error — Vigil alert
  GRAPHHEIGHT_UNREACHABLE:       'critical', // Infra break — Vigil alert
});

/**
 * Category by reason. Counters in /introspect group by category.
 * Every DENIAL key must have a matching category (verified in tests).
 */
export const DENIAL_CATEGORY = Object.freeze({
  SOURCE_ORGAN_INVALID:          'precondition',
  TOKEN_MISSING:                 'precondition',
  TOKEN_NOT_FOUND:               'validation',
  TOKEN_SPENT:                   'validation',
  TOKEN_SIGNATURE_INVALID:       'validation',
  TOKEN_EXPIRED:                 'validation',
  TOKEN_SCOPE_MISMATCH_TARGETS:  'validation',
  TOKEN_SCOPE_MISMATCH_ACTIONS:  'validation',
  CONDITIONS_NOT_MET:            'validation',
  CREDENTIAL_UNAVAILABLE:        'execution',
  UNKNOWN_ACTION_TYPE:           'execution',
  GRAPHHEIGHT_UNREACHABLE:       'infrastructure',
});

/**
 * Assert that a reason is a known constant. Throws if a future relay
 * introduces a new ad-hoc string. Call at every DENY site inside Cerberus.
 *
 * Because DENIAL is a key===value enum, hasOwnProperty on the reason string
 * is equivalent to checking membership in the set of allowed values.
 */
export function assertKnownReason(reason) {
  if (!Object.prototype.hasOwnProperty.call(DENIAL, reason)) {
    throw new Error(
      `Unknown denial reason: ${reason} (must be added to lib/denial-reasons.js)`,
    );
  }
  return reason;
}
