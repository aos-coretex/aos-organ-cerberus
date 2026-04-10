/**
 * Spine directed message dispatcher for Cerberus.
 *
 * Cerberus is a narrow consumer on Spine:
 *   - ATM from Thalamus  → execution gateway (atm-handler)
 *   - OTM event_type=credential_rotation_notification → rotation handler
 *
 * Any other directed message is logged and ignored. Unknown message types
 * are logged with their type so that operator debugging works without
 * requiring a code change to see what arrived.
 *
 * Return shape:
 *   { handled: true,  result: <engine or rotation result> }
 *   { handled: false, reason: '<why>' }
 *
 * The createOrgan onMessage callback is awaited by the live loop; the return
 * value is currently logged but not routed back to Spine (Cerberus does not
 * produce directed-response ATMs — its outputs are execution_completed /
 * execution_denied / token_execution_failed OTMs emitted from the engine).
 */
export function createSpineCommandHandler({ atmHandler, rotationHandler, logger }) {
  async function handle(message) {
    if (message == null) {
      logger.log('spine_message_null');
      return { handled: false, reason: 'null_message' };
    }

    if (message.type === 'ATM') {
      return atmHandler.handle(message);
    }

    if (message.type === 'OTM') {
      const eventType = message?.payload?.event_type;
      if (eventType === 'credential_rotation_notification') {
        const result = await rotationHandler(message.payload);
        return { handled: true, result };
      }
      logger.log('otm_unhandled', {
        event_type: eventType ?? null,
        message_id: message?.message_id ?? null,
      });
      return { handled: false, reason: 'unhandled_event_type' };
    }

    logger.log('spine_message_unknown_type', { type: message?.type ?? null });
    return { handled: false, reason: 'unknown_type' };
  }

  return { handle };
}
