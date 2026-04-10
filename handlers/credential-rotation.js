/**
 * Credential rotation handler — pure dispatcher.
 *
 * Accepts a rotation notification (from Spine OTM or filesystem watcher),
 * extracts the credential name, and calls credentialStore.rotate(name).
 *
 * Spine subscription and OTM envelope decoding are wired in relay c0m-6.
 * This module is transport-agnostic so that whichever mechanism delivers
 * the notification, the business logic is the same.
 *
 * On successful rotation, the handler writes a credential_rotated audit
 * record via the audit writer (relay c0m-5). The audit call is fire-and-
 * forget: audit failures never break rotation. The audit record contains
 * only metadata — old_generation and new_generation — never the credential
 * values themselves.
 *
 * @param {object} deps
 * @param {{ rotate: Function, status?: Function }} deps.credentialStore
 * @param {{ log: Function }} deps.logger
 * @param {{ recordCredentialRotated: Function } | undefined} [deps.auditWriter]
 * @returns {(notification: { credential_name: string }) => Promise<{ rotated: boolean, reason?: string }>}
 */
export function createRotationHandler({ credentialStore, logger, auditWriter }) {
  return async function handleRotation(notification) {
    const name = notification?.credential_name;
    if (!name) {
      logger.log('rotation_notification_missing_name');
      return { rotated: false, reason: 'missing_name' };
    }

    // Capture the outgoing generation BEFORE rotate() promotes the new one,
    // so the audit record can report old→new. status() is best-effort — if
    // the store has no entry yet, old_generation is null.
    let oldGeneration = null;
    if (typeof credentialStore.status === 'function') {
      const snapshot = credentialStore.status();
      const entry = snapshot.credentials?.find((c) => c.name === name);
      oldGeneration = entry?.current_generation ?? null;
    }

    const result = credentialStore.rotate(name);
    logger.log('rotation_handled', { name, result });

    if (result.rotated && auditWriter) {
      try {
        const p = auditWriter.recordCredentialRotated({
          credential_name: name,
          old_generation: oldGeneration,
          new_generation: result.generation,
        });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch {
        // Audit must never break rotation.
      }
    }

    return result;
  };
}
