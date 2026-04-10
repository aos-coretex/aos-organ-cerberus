/**
 * Denial Broadcaster — emits an OTM on every Cerberus denial so other organs
 * can observe refusal patterns in real time.
 *
 * Why broadcast: a sudden spike in TOKEN_SPENT suggests a replay attack; a
 * spike in CREDENTIAL_UNAVAILABLE suggests a secrets-store rotation failure;
 * a spike in SOURCE_ORGAN_INVALID suggests someone is bypassing Thalamus.
 * Vigil, Lobe, and operator dashboards subscribe to these events.
 *
 * Failure policy: broadcast is NEVER load-bearing for the denial decision.
 * If Spine is unreachable the denial still counts and still returns the
 * correct shape to the caller — we log 'denial_broadcast_failed' and move on.
 * The execution-engine wraps broadcast() in .catch(() => {}) as belt-and-
 * suspenders; inside the broadcaster we already swallow errors.
 *
 * Guardrail scope: assertKnownReason runs upstream in denied(). The broadcaster
 * itself is permissive so that if the engine ever broadcasts directly (it does
 * not today) a transient unknown value can still reach observers with a
 * 'error' severity default.
 */

import { generateUrn } from '@coretex/organ-boot/urn';
import { DENIAL_SEVERITY } from './denial-reasons.js';

/**
 * @param {object} deps
 * @param {{ broadcast: (otm: object) => Promise<void> }} deps.spine
 * @param {{ log: (event: string, data?: object) => void }} deps.logger
 */
export function createDenialBroadcaster({ spine, logger }) {
  async function broadcast({ executionId, tokenUrn, reason, detail }) {
    const otm = {
      type: 'OTM',
      source_organ: 'Cerberus',
      target_organ: '*',
      message_id: generateUrn('otm'),
      timestamp: new Date().toISOString(),
      payload: {
        event_type: 'execution_denied',
        execution_id: executionId,
        token_urn: tokenUrn,
        reason,
        severity: DENIAL_SEVERITY[reason] ?? 'error',
        detail,
      },
    };
    try {
      await spine.broadcast(otm);
    } catch (err) {
      // Broadcast failure is non-fatal — denial still counts, still logs.
      logger.log('denial_broadcast_failed', {
        execution_id: executionId,
        reason,
        error: err.message,
      });
    }
  }
  return { broadcast };
}
