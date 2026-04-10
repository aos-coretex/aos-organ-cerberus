/**
 * Write executor dispatcher — Cerberus's outbound write lane.
 *
 * MP-10 interim supports one executor: `graph_concept_upsert` (POST to the
 * Graph organ's /concepts endpoint with a Bearer credential). Other write
 * types (PostgreSQL for Radiant/Minder, filesystem for SafeVault, etc.) are
 * added as organs are migrated to write-free mode. The execution engine's
 * structure does not change when executors are added — only the `executors`
 * map grows.
 *
 * Executor contract:
 *   executor(request, credential) → { ok: true, result } | { ok: false, reason, detail }
 *
 * Security rules (enforced by convention + test regression):
 *   - The credential value is used directly in the outbound HTTP request and
 *     is NEVER logged, NEVER included in the return object, NEVER passed
 *     through to any other module.
 *   - The execution engine releases the credential after the executor returns.
 *   - Errors from downstream writes return `WRITE_TARGET_ERROR` — this is the
 *     case that triggers roll-forward in the execution engine.
 *   - `UNKNOWN_ACTION_TYPE` is a Cerberus-internal misconfiguration. The
 *     execution engine pre-checks `has(action_type)` before marking SPENT so
 *     this code path should not be reached in production — defence in depth.
 */

import { DENIAL } from './denial-reasons.js';

export function createWriteExecutors({ config, logger }) {
  const executors = {
    async graph_concept_upsert(request, credential) {
      const { concept_urn, concept_type, concept_data } = request.payload || {};
      if (!concept_urn || !concept_type || !concept_data) {
        return {
          ok: false,
          reason: 'MALFORMED_REQUEST',
          detail: 'concept_urn, concept_type, concept_data required',
        };
      }

      // The credential is a bearer token for the Graph write lane. Graph's
      // write endpoint validates the credential against its own registered
      // write tokens (configured at Graph startup via Keychain). Only Cerberus
      // holds a valid write credential — other organs cannot reach this path.
      let response;
      try {
        response = await fetch(`${config.graphUrl}/concepts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${credential.value}`,
            'X-Organ-Name': 'Cerberus',
          },
          body: JSON.stringify({
            urn: concept_urn,
            type: concept_type,
            data: concept_data,
          }),
        });
      } catch (err) {
        logger?.log?.('write_target_network_error', { action_type: 'graph_concept_upsert', error: err.message });
        return {
          ok: false,
          reason: 'WRITE_TARGET_ERROR',
          detail: { network_error: err.message },
        };
      }

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        logger?.log?.('write_target_error', {
          action_type: 'graph_concept_upsert',
          status: response.status,
        });
        return {
          ok: false,
          reason: 'WRITE_TARGET_ERROR',
          detail: { status: response.status, body: body.slice(0, 200) },
        };
      }

      const body = await response.json();
      return { ok: true, result: { urn: body.urn, status: body.status ?? 'created' } };
    },
  };

  function execute(request, credential) {
    const executor = executors[request.action_type];
    if (!executor) {
      return Promise.resolve({
        ok: false,
        reason: DENIAL.UNKNOWN_ACTION_TYPE,
        detail: { action_type: request.action_type },
      });
    }
    return executor(request, credential);
  }

  function has(actionType) {
    return Object.prototype.hasOwnProperty.call(executors, actionType);
  }

  return { execute, has };
}
