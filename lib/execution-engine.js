/**
 * Execution Engine — Cerberus's authoritative write path.
 *
 * Orders the full execution sequence per RFI-1 Q1 Option C
 * (SPENT-on-commencement with roll-forward):
 *
 *   1. Validate the token (relay c0m-1 pipeline) — on fail → DENY, token untouched
 *   2. Acquire credential                        — on null → DENY (CREDENTIAL_UNAVAILABLE), token untouched
 *   2b. Pre-execute action-type check           — on unknown → DENY (UNKNOWN_ACTION_TYPE), token untouched, credential released
 *   3. Mark SPENT (infrastructure exemption)    — on fail → DENY (GRAPHHEIGHT_UNREACHABLE), token untouched
 *   4. Execute the governed write
 *        success → emit execution_completed OTM (broadcast)
 *        failure → emit token_execution_failed OTM to Nomos (ROLL-FORWARD)
 *   5. ALWAYS release the credential (try/finally)
 *
 * Critical invariants:
 *   - SPENT happens BEFORE execute. Blockchain-compatible one-shot semantics.
 *   - Roll-forward is a new OTM, not a token un-SPEND. Nomos decides whether
 *     to mint a replacement token with replaces_token_urn.
 *   - Execution is not atomic with SPENT marking. If execution succeeds but
 *     the execution_completed broadcast fails, the token is still SPENT and
 *     the write has landed — we log and move on; the target's state is
 *     authoritative.
 *   - Credentials ALWAYS release, via try/finally after markSpent succeeds,
 *     and via explicit release on the pre-SPENT early-return paths.
 *   - Every DENY path passes through denied() exactly once. denied() is the
 *     single funnel for counter + broadcaster — coverage is tested in
 *     execution-engine-denial-coverage.test.js. Rollforwards do NOT go
 *     through denied() — they are execution_failed, not denials.
 *
 * The engine exposes a single `execute({ atm, request })` method. The HTTP
 * status mapping (executed→200, denied→403, execution_failed→202) is the
 * route's concern, not the engine's. The engine returns a uniform shape
 * regardless of which branch it took.
 */

import { generateUrn } from '@coretex/organ-boot/urn';
import { markSpent as defaultMarkSpent } from './graph-adapter.js';
import { composeRollForwardOtm, composeExecutionCompletedOtm } from './roll-forward.js';
import { DENIAL, DENIAL_SEVERITY, assertKnownReason } from './denial-reasons.js';

export function createExecutionEngine({
  config,
  validator,
  credentialStore,
  executors,
  spine,
  logger,
  denialCounter,
  denialBroadcaster,
  executionStats,
  auditWriter,
  deps = {},
}) {
  // DI hook so tests can stub markSpent without touching fetch.
  const markSpent = deps.markSpent ?? defaultMarkSpent;

  // Fire-and-forget audit helper. Audit writes are infrastructure-exempt and
  // MUST NOT affect the execution outcome. Errors are already swallowed
  // inside the writer; the outer .catch is belt-and-suspenders for any
  // synchronous throw during call-site construction.
  function fireAudit(method, data) {
    if (!auditWriter) return;
    try {
      const p = auditWriter[method](data);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // Swallow — audit must never break execution.
    }
  }

  async function execute({ atm, request }) {
    const executionId = generateUrn('execution');
    const tokenUrn = atm?.payload?.token_urn;

    if (executionStats) executionStats.recordAttempt();

    // --- Step 0: Audit the attempt BEFORE validation runs ---
    // Every /execute call produces exactly one execution_attempt audit record,
    // regardless of the final outcome. This is the root record in the audit
    // trail for a given execution_id.
    fireAudit('recordAttempt', {
      execution_id: executionId,
      token_urn: tokenUrn ?? null,
      action_type: request?.action_type ?? null,
      targets: request?.targets ?? null,
      credential_name: request?.credential_name ?? null,
    });

    // --- Step 1: Validate ---
    const validation = await validator.validate({ atm, request });
    if (!validation.valid) {
      logger.log('execution_denied', {
        execution_id: executionId,
        token_urn: tokenUrn,
        reason: validation.reason,
        detail: validation.detail,
      });
      return denied(executionId, tokenUrn, validation.reason, validation.detail);
    }

    const token = validation.token;
    const apRef = token.ap_reference;
    const rulingRef = token.ruling_reference;

    // --- Step 2: Acquire credential ---
    const credentialName = request.credential_name;
    if (!credentialName) {
      logger.log('execution_denied', {
        execution_id: executionId,
        token_urn: tokenUrn,
        reason: DENIAL.CREDENTIAL_UNAVAILABLE,
        detail: 'credential_name required',
      });
      return denied(executionId, tokenUrn, DENIAL.CREDENTIAL_UNAVAILABLE, {
        reason: 'credential_name required in request',
      });
    }
    const credential = credentialStore.acquire(credentialName);
    if (!credential) {
      logger.log('execution_denied', {
        execution_id: executionId,
        token_urn: tokenUrn,
        reason: DENIAL.CREDENTIAL_UNAVAILABLE,
        credential_name: credentialName,
      });
      return denied(executionId, tokenUrn, DENIAL.CREDENTIAL_UNAVAILABLE, {
        credential_name: credentialName,
      });
    }

    // --- Step 2b: Pre-execute action-type check ---
    // Cerberus must know it can execute before it commits the token. If the
    // token scope allows an action_type for which we have no executor, that
    // is Cerberus-side misconfiguration — pre-SPENT denial, not post-SPENT
    // rollforward. Credential must be explicitly released before returning
    // because we have not yet entered the try/finally block.
    if (!executors.has(request.action_type)) {
      logger.log('execution_denied', {
        execution_id: executionId,
        token_urn: tokenUrn,
        reason: DENIAL.UNKNOWN_ACTION_TYPE,
        action_type: request.action_type,
      });
      credentialStore.release(credentialName, credential.generation);
      return denied(executionId, tokenUrn, DENIAL.UNKNOWN_ACTION_TYPE, {
        action_type: request.action_type,
      });
    }

    try {
      // --- Step 3: Mark SPENT (infrastructure exemption) ---
      // Committing to execution. From this point forward the token cannot be
      // reused. If execution fails, we emit a roll-forward OTM to Nomos.
      let spentResult;
      try {
        spentResult = await markSpent(config.graphUrl, tokenUrn, executionId);
        logger.log('token_spent', { execution_id: executionId, token_urn: tokenUrn });
        fireAudit('recordCommitted', {
          execution_id: executionId,
          token_urn: tokenUrn,
          spent_via: spentResult?.source ?? null,
        });
      } catch (err) {
        logger.log('execution_denied', {
          execution_id: executionId,
          token_urn: tokenUrn,
          reason: DENIAL.GRAPHHEIGHT_UNREACHABLE,
          step: 'markSpent',
          error: err.message,
        });
        return denied(executionId, tokenUrn, DENIAL.GRAPHHEIGHT_UNREACHABLE, {
          step: 'markSpent',
          error: err.message,
        });
      }

      // --- Step 4: Execute ---
      const executorResult = await executors.execute(request, credential);

      if (executorResult.ok) {
        logger.log('execution_completed', {
          execution_id: executionId,
          token_urn: tokenUrn,
          action_type: request.action_type,
        });

        // Broadcast the result. Failures here are logged but do not affect
        // the execution outcome — the write landed, the token is SPENT.
        const completedOtm = composeExecutionCompletedOtm({
          executionId,
          tokenUrn,
          apRef,
          result: executorResult.result,
        });
        try {
          await spine.broadcast(completedOtm);
        } catch (broadcastErr) {
          logger.log('broadcast_failed', {
            execution_id: executionId,
            broadcast_event: 'execution_completed',
            error: broadcastErr.message,
          });
        }

        if (executionStats) executionStats.recordExecuted();

        fireAudit('recordCompleted', {
          execution_id: executionId,
          token_urn: tokenUrn,
          action_type: request.action_type,
          result: executorResult.result,
        });

        return {
          execution_id: executionId,
          token_urn: tokenUrn,
          status: 'executed',
          result: executorResult.result,
        };
      }

      // --- Roll-forward path ---
      // Execution failed after SPENT was marked. Emit token_execution_failed
      // OTM directed to Nomos. Nomos may issue a replacement token.
      //
      // NOTE: rollforwards are NOT denials. They do not pass through denied(),
      // do not increment the denial counter, and do not emit execution_denied
      // broadcasts. They have their own directed OTM (composeRollForwardOtm).
      logger.log('execution_failed_rollforward', {
        execution_id: executionId,
        token_urn: tokenUrn,
        reason: executorResult.reason,
        detail: executorResult.detail,
      });

      const rollForwardOtm = composeRollForwardOtm({
        originalTokenUrn: tokenUrn,
        apRef,
        rulingRef,
        executionId,
        reason: executorResult.reason,
        detail: executorResult.detail,
      });
      try {
        await spine.send(rollForwardOtm);
      } catch (sendErr) {
        // Can't reach Nomos. Token is SPENT, write failed. Log loudly so an
        // operator can reconcile from the audit trail (relay c0m-5).
        logger.log('rollforward_send_failed', {
          execution_id: executionId,
          token_urn: tokenUrn,
          error: sendErr.message,
        });
      }

      if (executionStats) executionStats.recordRolledForward();

      fireAudit('recordRolledForward', {
        execution_id: executionId,
        token_urn: tokenUrn,
        failure_reason: executorResult.reason,
        failure_detail: executorResult.detail,
        rollforward_sent_to: 'Nomos',
      });

      return {
        execution_id: executionId,
        token_urn: tokenUrn,
        status: 'execution_failed',
        reason: executorResult.reason,
        detail: executorResult.detail,
        rollforward_sent: true,
      };
    } finally {
      // --- Step 5: Always release credential on post-acquire paths ---
      credentialStore.release(credentialName, credential.generation);
    }
  }

  function denied(executionId, tokenUrn, reason, detail) {
    // Guardrail: every reason funneled through denied() must be a known
    // constant. If a future relay introduces an ad-hoc string, this throws
    // at runtime — the test suite catches it; the process halts in prod.
    const safe = assertKnownReason(reason);
    if (denialCounter) denialCounter.record(safe);
    if (denialBroadcaster) {
      // Fire-and-forget. broadcaster already swallows spine errors internally;
      // the outer .catch is belt-and-suspenders for any synchronous throw in
      // broadcaster composition. Broadcast must NEVER block or fail the denial.
      denialBroadcaster
        .broadcast({ executionId, tokenUrn, reason: safe, detail })
        .catch(() => {});
    }
    fireAudit('recordDenied', {
      execution_id: executionId,
      token_urn: tokenUrn ?? null,
      reason: safe,
      severity: DENIAL_SEVERITY[safe] ?? 'error',
      detail,
    });
    return {
      execution_id: executionId,
      token_urn: tokenUrn,
      status: 'denied',
      reason: safe,
      detail,
    };
  }

  return { execute };
}
