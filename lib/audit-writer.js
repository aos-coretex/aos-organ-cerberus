/**
 * Audit Writer — append-only execution audit trail for Cerberus.
 *
 * INFRASTRUCTURE EXEMPTION from ATM governance (architectural conclusions
 * Section 10). Audit writes do not require authorization tokens for the same
 * reason SPENT marking does not: requiring an ATM to audit an authorization
 * would create infinite regress (who audits the audit authorization?).
 *
 * Append-only discipline: this module only calls POST /concepts on the Graph
 * adapter. It NEVER calls PATCH, PUT, or DELETE on cerberus_audit rows. Once
 * written, an audit concept is immutable. This is enforced by convention and
 * verified by a grep in the relay verification step.
 *
 * Fire-and-forget semantics: audit failures are logged but do not affect the
 * execution outcome. An execution that succeeds but fails to audit is still
 * considered successful — the executor landed the write, the token is SPENT,
 * the target system is authoritative. Operators reconcile missing audit
 * entries from Spine broadcasts. This rarely happens: if the execution
 * pipeline is up, Graph is up (it's the same adapter used for markSpent).
 *
 * No credentials in audit records: the writer NEVER includes credential
 * values, token signatures, or any secret material. Audit records are
 * operational metadata only. Verified by the no-secrets test suite.
 *
 * @param {object} deps
 * @param {{ graphUrl: string }} deps.config
 * @param {{ log: (event: string, data?: object) => void }} deps.logger
 */

import { generateUrn } from '@coretex/organ-boot/urn';

const TIMESTAMP_FIELD_BY_EVENT = {
  execution_attempt:        'attempted_at',
  execution_denied:         'denied_at',
  execution_committed:      'committed_at',
  execution_completed:      'completed_at',
  execution_rolled_forward: 'rolled_forward_at',
  credential_rotated:       'rotated_at',
};

export function createAuditWriter({ config, logger }) {
  async function write(eventType, data) {
    const auditUrn = generateUrn('cerberus_audit');
    const timestampField = TIMESTAMP_FIELD_BY_EVENT[eventType] ?? 'recorded_at';
    const conceptData = {
      event_type: eventType,
      ...data,
      [timestampField]: data[timestampField] ?? new Date().toISOString(),
    };

    try {
      const response = await fetch(`${config.graphUrl}/concepts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Organ-Name': 'Cerberus',
          'X-Infrastructure-Exemption': 'cerberus-audit-trail',
        },
        body: JSON.stringify({
          urn: auditUrn,
          type: 'cerberus_audit',
          data: conceptData,
        }),
      });

      if (!response.ok) {
        logger.log('audit_write_failed', {
          urn: auditUrn,
          event_type: eventType,
          graph_status: response.status,
        });
        return { ok: false, urn: auditUrn, reason: 'graph_error' };
      }

      return { ok: true, urn: auditUrn };
    } catch (err) {
      logger.log('audit_write_failed', {
        urn: auditUrn,
        event_type: eventType,
        error: err.message,
      });
      return { ok: false, urn: auditUrn, reason: 'network_error' };
    }
  }

  return {
    write,
    recordAttempt:           (data) => write('execution_attempt', data),
    recordDenied:            (data) => write('execution_denied', data),
    recordCommitted:         (data) => write('execution_committed', data),
    recordCompleted:         (data) => write('execution_completed', data),
    recordRolledForward:     (data) => write('execution_rolled_forward', data),
    recordCredentialRotated: (data) => write('credential_rotated', data),
  };
}
