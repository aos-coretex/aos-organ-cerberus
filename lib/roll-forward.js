/**
 * OTM composers for the Cerberus execution engine.
 *
 * Two events flow out of a completed execution:
 *
 *   1. execution_completed — broadcast OTM (target_organ: '*') announcing a
 *      successful governed write. Consumed by anything that cares about
 *      state changes (Lobe, Vigil, audit).
 *
 *   2. token_execution_failed — directed OTM (target_organ: 'Nomos') for the
 *      roll-forward path. This fires when execution was attempted AFTER
 *      SPENT was marked and the write failed at the target. Per RFI-1 Q1
 *      Option C, Nomos consumes this and may mint a replacement
 *      authorization token (via a new `replaces_token_urn` field) tied to
 *      the original AP and reusing the original ruling. The decision to
 *      mint a replacement is Nomos's — Cerberus only reports.
 *
 * INFRASTRUCTURE EXEMPTION: the `token_execution_failed` OTM does NOT require
 * its own ATM. Same reasoning as SPENT marking — no infinite regress.
 * Architectural conclusions Section 10 covers both.
 */

import { generateUrn } from '@coretex/organ-boot/urn';

/**
 * Compose a token_execution_failed OTM directed to Nomos.
 *
 * @param {object} params
 * @param {string} params.originalTokenUrn
 * @param {string} params.apRef               — AP that originally justified this execution
 * @param {string} params.rulingRef           — Ruling that issued the token
 * @param {string} params.executionId         — Cerberus's execution ID (audit lineage)
 * @param {string} params.reason              — Executor's reason code (e.g. WRITE_TARGET_ERROR)
 * @param {object} params.detail              — Executor's detail object
 * @returns {object} OTM envelope ready for directed Spine delivery to Nomos
 */
export function composeRollForwardOtm({
  originalTokenUrn,
  apRef,
  rulingRef,
  executionId,
  reason,
  detail,
}) {
  return {
    type: 'OTM',
    source_organ: 'Cerberus',
    target_organ: 'Nomos',
    message_id: generateUrn('otm'),
    timestamp: new Date().toISOString(),
    payload: {
      event_type: 'token_execution_failed',
      original_token_urn: originalTokenUrn,
      ap_ref: apRef,
      ruling_ref: rulingRef,
      execution_id: executionId,
      failure_reason: reason,
      failure_detail: detail,
    },
  };
}

/**
 * Compose an execution_completed OTM for Spine broadcast.
 *
 * @param {object} params
 * @param {string} params.executionId
 * @param {string} params.tokenUrn
 * @param {string} params.apRef
 * @param {object} params.result — opaque result payload from the write executor
 * @returns {object} OTM envelope ready for broadcast
 */
export function composeExecutionCompletedOtm({ executionId, tokenUrn, apRef, result }) {
  return {
    type: 'OTM',
    source_organ: 'Cerberus',
    target_organ: '*',
    message_id: generateUrn('otm'),
    timestamp: new Date().toISOString(),
    payload: {
      event_type: 'execution_completed',
      execution_id: executionId,
      token_urn: tokenUrn,
      ap_ref: apRef,
      status: 'executed',
      result,
    },
  };
}
