/**
 * ATM Handler — receives directed Authorization Token Messages from Spine
 * and dispatches them to the execution engine.
 *
 * An ATM carries a token URN and scope. The execution request (targets,
 * action_type, payload, conditionState, credential_name) is embedded in
 * the ATM's `payload.execution_request` field — Thalamus packages both
 * sides of the authorization/execution pair into a single directed message.
 * Future relays may split them into separate OTM + ATM if the ATM envelope
 * needs to stay signature-clean.
 *
 * Source verification happens twice — defence-in-depth:
 *   1. Here, at Spine ingress, before any work is done.
 *   2. Inside the token validator (relay c0m-1), via `requiredAtmSourceOrgan`.
 * The duplication is intentional: by the time a misrouted ATM reaches the
 * validator we have already spent cycles; rejecting at the handler prevents
 * that waste.
 *
 * Engine exceptions are re-thrown so Spine's delivery layer can decide about
 * retry / dead-letter. The execution engine itself should not throw in
 * practice — it catches every denial path internally — but if it ever does,
 * the operator wants a visible failure, not a silent "handled".
 *
 * @param {object} deps
 * @param {{ execute: (params: {atm, request}) => Promise<object> }} deps.executionEngine
 * @param {{ log: (event: string, data?: object) => void }} deps.logger
 */
export function createAtmHandler({ executionEngine, logger }) {
  async function handle(message) {
    if (message?.type !== 'ATM') {
      logger.log('atm_handler_wrong_type', { received_type: message?.type ?? null });
      return { handled: false, reason: 'not_atm' };
    }

    if (message?.source_organ !== 'Thalamus') {
      logger.log('atm_rejected_wrong_source', {
        source_organ: message?.source_organ ?? null,
        message_id: message?.message_id ?? null,
      });
      return { handled: false, reason: 'source_organ_invalid' };
    }

    const execRequest = message?.payload?.execution_request;
    if (!execRequest) {
      logger.log('atm_rejected_missing_execution_request', {
        message_id: message?.message_id ?? null,
      });
      return { handled: false, reason: 'missing_execution_request' };
    }

    const result = await executionEngine.execute({ atm: message, request: execRequest });
    logger.log('atm_dispatched', {
      message_id: message.message_id ?? null,
      execution_id: result.execution_id,
      status: result.status,
      reason: result.reason ?? null,
    });
    return { handled: true, result };
  }

  return { handle };
}
