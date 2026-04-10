/**
 * Token Validator — 6-step fail-closed validation pipeline.
 *
 * Cerberus is deterministic. This module contains no LLM calls, no heuristics,
 * no reasoning — only boolean checks against declarative token state.
 *
 * Pipeline short-circuits at the first failure: once any check fails, no later
 * check runs. This prevents leaking validation work on tokens that will be denied.
 *
 * fail() returns a structured object. Exceptions are reserved for infrastructure
 * errors (network, Graph unreachable) that collapse to GRAPHHEIGHT_UNREACHABLE.
 *
 * This module is pure — it does not mark SPENT and does not execute. That is
 * the execution engine's job (relay c0m-3). POST /validate is safe to call
 * arbitrarily — it has no side effects.
 */

import {
  checkSpent as defaultCheckSpent,
  getTokenConcept as defaultGetTokenConcept,
} from './graph-adapter.js';
import { verifySignature as defaultVerifySignature } from './signature-verifier.js';
import { DENIAL, assertKnownReason } from './denial-reasons.js';

// Re-export so relay 1 tests and any importer of token-validator can still
// reference validator.DENIAL unchanged. Relay 4 moved the canonical taxonomy
// to ./denial-reasons.js — this module is now a consumer, not an owner.
export { DENIAL };

/**
 * Create a token validator.
 *
 * @param {object} opts
 * @param {object} opts.config — Cerberus config (graphUrl, requiredAtmSourceOrgan)
 * @param {object} [opts.deps] — optional dependency overrides for testing.
 *   Exposes checkSpent / getTokenConcept / verifySignature so individual
 *   tests can isolate a single step of the pipeline without touching fetch.
 *   In production, all three default to the direct module imports.
 * @returns {{ validate: (params: { atm: object, request: object }) => Promise<object> }}
 */
export function createTokenValidator({ config, deps = {} }) {
  const checkSpent = deps.checkSpent ?? defaultCheckSpent;
  const getTokenConcept = deps.getTokenConcept ?? defaultGetTokenConcept;
  const verifySignature = deps.verifySignature ?? defaultVerifySignature;

  async function validate({ atm, request }) {
    // --- Precondition: source_organ invariant ---
    if (!atm || atm.source_organ !== config.requiredAtmSourceOrgan) {
      return fail(DENIAL.SOURCE_ORGAN_INVALID, { observed: atm?.source_organ ?? null });
    }

    const tokenUrn = atm?.payload?.token_urn;
    if (!tokenUrn) return fail(DENIAL.TOKEN_MISSING);

    // --- Step 1: Token exists in Graph ---
    let tokenConcept;
    try {
      tokenConcept = await getTokenConcept(config.graphUrl, tokenUrn);
    } catch (err) {
      return fail(DENIAL.GRAPHHEIGHT_UNREACHABLE, { step: 'getTokenConcept', error: err.message });
    }
    if (!tokenConcept) return fail(DENIAL.TOKEN_NOT_FOUND, { token_urn: tokenUrn });

    // --- Step 2: Not SPENT (first substantive check — prevents replay) ---
    let spentResult;
    try {
      spentResult = await checkSpent(config.graphUrl, tokenUrn);
    } catch (err) {
      return fail(DENIAL.GRAPHHEIGHT_UNREACHABLE, { step: 'checkSpent', error: err.message });
    }
    if (spentResult.spent) {
      return fail(DENIAL.TOKEN_SPENT, { token_urn: tokenUrn, source: spentResult.source });
    }

    // --- Step 3: Signature (interim stub — always valid) ---
    const sig = verifySignature(tokenConcept);
    if (!sig.valid) return fail(DENIAL.TOKEN_SIGNATURE_INVALID, { reason: sig.reason });

    // --- Step 4: TTL ---
    const issuedAt = new Date(tokenConcept.issued_at).getTime();
    const ttlMs = (tokenConcept.scope?.ttl_seconds ?? 0) * 1000;
    if (!Number.isFinite(issuedAt) || ttlMs <= 0) {
      return fail(DENIAL.TOKEN_EXPIRED, { reason: 'malformed_ttl' });
    }
    if (Date.now() > issuedAt + ttlMs) {
      return fail(DENIAL.TOKEN_EXPIRED, {
        issued_at: tokenConcept.issued_at,
        ttl_seconds: tokenConcept.scope.ttl_seconds,
      });
    }

    // --- Step 5a: Scope — targets ---
    const tokenTargets = new Set(tokenConcept.scope?.targets ?? []);
    const requestedTargets = request?.targets ?? [];
    const unscopedTargets = requestedTargets.filter((t) => !tokenTargets.has(t));
    if (unscopedTargets.length > 0) {
      return fail(DENIAL.TOKEN_SCOPE_MISMATCH_TARGETS, { unscoped: unscopedTargets });
    }

    // --- Step 5b: Scope — action type ---
    const tokenActions = new Set(tokenConcept.scope?.action_types ?? []);
    if (!request?.action_type || !tokenActions.has(request.action_type)) {
      return fail(DENIAL.TOKEN_SCOPE_MISMATCH_ACTIONS, {
        requested: request?.action_type ?? null,
        allowed: Array.from(tokenActions),
      });
    }

    // --- Step 6: Conditions ---
    // Conditions are opaque named flags in the interim. `conditionState[c] === true`
    // is the only accepted form. The execution-request builder (relay c0m-3 dispatcher)
    // is responsible for populating conditionState with the right keys — Cerberus
    // does not interpret what a condition means.
    const conditions = tokenConcept.scope?.conditions ?? [];
    const conditionState = request?.conditionState ?? {};
    const unmet = conditions.filter((c) => conditionState[c] !== true);
    if (unmet.length > 0) return fail(DENIAL.CONDITIONS_NOT_MET, { unmet });

    // All 6 checks passed.
    return { valid: true, token: tokenConcept };
  }

  return { validate };
}

function fail(reason, detail) {
  return { valid: false, reason: assertKnownReason(reason), detail: detail ?? null };
}
