/**
 * Graph organ adapter — Cerberus view.
 *
 * Cerberus reads authorization_token concepts, queries token SPENT state,
 * and marks tokens SPENT as part of the SPENT-on-commencement execution flow
 * (relay c0m-3). Audit writes land in relay c0m-5.
 *
 * SPENT state path:
 *   Primary  — Graphheight 411 blockchain via POST /adapter/checkSpent (locked API).
 *              Stubbed in Graph organ today (returns 501 per MP-3 relay-e3d-5).
 *   Fallback — read the `spent` boolean on the authorization_token concept.
 *              This path disappears when Graphheight 411 is operational; only the
 *              direct blockchain call remains. The fallback is an architectural
 *              bridge, not a contingency — RFI-1 smaller-note 2 decision.
 *
 * All outbound calls carry X-Organ-Name: Cerberus for Graph adapter telemetry.
 */

import { createLogger } from './logger.js';

const { log } = createLogger({ organ: 'Cerberus' });

/**
 * Check if a token is SPENT via the Graph adapter.
 *
 * @param {string} graphUrl
 * @param {string} tokenUrn
 * @returns {Promise<{ spent: boolean, source: 'blockchain' | 'concept-fallback' }>}
 * @throws {Error} on any non-2xx, non-501 upstream error — caller must DENY.
 */
export async function checkSpent(graphUrl, tokenUrn) {
  const primary = await fetch(`${graphUrl}/adapter/checkSpent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Organ-Name': 'Cerberus',
    },
    body: JSON.stringify({ token_urn: tokenUrn }),
  });

  if (primary.ok) {
    const body = await primary.json();
    const result = { spent: Boolean(body.spent), source: 'blockchain' };
    log('spent_check', { token_urn: tokenUrn, spent: result.spent, source: result.source });
    return result;
  }

  if (primary.status === 501) {
    return checkSpentViaConcept(graphUrl, tokenUrn);
  }

  log('spent_check_upstream_error', { token_urn: tokenUrn, status: primary.status });
  throw new Error(`checkSpent upstream error: ${primary.status}`);
}

async function checkSpentViaConcept(graphUrl, tokenUrn) {
  const response = await fetch(`${graphUrl}/concepts/${encodeURIComponent(tokenUrn)}`, {
    method: 'GET',
    headers: { 'X-Organ-Name': 'Cerberus' },
  });

  if (response.status === 404) {
    // Not registered in Graph. Returning spent:true here would shadow the
    // TOKEN_NOT_FOUND reason — let getTokenConcept raise it instead.
    log('spent_check_fallback_missing', { token_urn: tokenUrn });
    return { spent: false, source: 'concept-fallback' };
  }

  if (!response.ok) {
    log('spent_check_fallback_error', { token_urn: tokenUrn, status: response.status });
    throw new Error(`concept-fallback upstream error: ${response.status}`);
  }

  const concept = await response.json();
  const spent = Boolean(concept?.data?.spent);
  log('spent_check', { token_urn: tokenUrn, spent, source: 'concept-fallback' });
  return { spent, source: 'concept-fallback' };
}

/**
 * Retrieve the authorization_token concept from Graph.
 * Returns the concept's `data` object (scope, issued_at, issued_by, ...), or null on 404.
 *
 * @param {string} graphUrl
 * @param {string} tokenUrn
 * @returns {Promise<object | null>}
 */
export async function getTokenConcept(graphUrl, tokenUrn) {
  const response = await fetch(`${graphUrl}/concepts/${encodeURIComponent(tokenUrn)}`, {
    method: 'GET',
    headers: { 'X-Organ-Name': 'Cerberus' },
  });

  if (response.status === 404) {
    log('token_concept_missing', { token_urn: tokenUrn });
    return null;
  }
  if (!response.ok) {
    log('token_concept_upstream_error', { token_urn: tokenUrn, status: response.status });
    throw new Error(`getTokenConcept upstream error: ${response.status}`);
  }

  const concept = await response.json();
  return concept?.data ?? null;
}

/**
 * Mark a token as SPENT via the Graph adapter.
 *
 * INFRASTRUCTURE EXEMPTION — this write does NOT require an ATM. It is a
 * Cerberus-internal operation documented in architectural conclusions
 * Section 10. Same reasoning as the SPENT-check itself (no infinite regress:
 * who authorizes the authorization marker?).
 *
 * Interim: if the locked markSpent endpoint returns 501, fall back to
 * updateConcept (PATCH) on the authorization_token concept, setting
 * `data.spent = true` plus audit lineage fields. When Graphheight 411 is
 * operational, the fallback path goes away — only the direct blockchain
 * call remains.
 *
 * SPENT-on-commencement (RFI-1 Q1 Option C): this is called BEFORE the
 * write is attempted. If the write subsequently fails, Cerberus emits a
 * `token_execution_failed` OTM to Nomos (roll-forward); the token stays
 * SPENT. Nomos may mint a replacement.
 *
 * @param {string} graphUrl
 * @param {string} tokenUrn
 * @param {string} executionId — Cerberus's execution ID, for audit lineage
 * @returns {Promise<{ status: 'spent', source: 'blockchain' | 'concept-fallback' }>}
 * @throws {Error} on any non-2xx, non-501 upstream error — caller must DENY
 */
export async function markSpent(graphUrl, tokenUrn, executionId) {
  const primary = await fetch(`${graphUrl}/adapter/markSpent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Organ-Name': 'Cerberus',
    },
    body: JSON.stringify({
      token_urn: tokenUrn,
      executor: 'Cerberus',
      execution_id: executionId,
    }),
  });

  if (primary.ok) {
    log('token_marked_spent', { token_urn: tokenUrn, execution_id: executionId, source: 'blockchain' });
    return { status: 'spent', source: 'blockchain' };
  }

  if (primary.status === 501) {
    return markSpentViaConcept(graphUrl, tokenUrn, executionId);
  }

  log('mark_spent_upstream_error', { token_urn: tokenUrn, status: primary.status });
  throw new Error(`markSpent upstream error: ${primary.status}`);
}

async function markSpentViaConcept(graphUrl, tokenUrn, executionId) {
  const response = await fetch(`${graphUrl}/concepts/${encodeURIComponent(tokenUrn)}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'X-Organ-Name': 'Cerberus',
    },
    body: JSON.stringify({
      data: {
        spent: true,
        spent_at: new Date().toISOString(),
        spent_by_execution: executionId,
      },
    }),
  });

  if (!response.ok) {
    log('mark_spent_fallback_error', { token_urn: tokenUrn, status: response.status });
    throw new Error(`markSpent concept-fallback error: ${response.status}`);
  }

  log('token_marked_spent', { token_urn: tokenUrn, execution_id: executionId, source: 'concept-fallback' });
  return { status: 'spent', source: 'concept-fallback' };
}
