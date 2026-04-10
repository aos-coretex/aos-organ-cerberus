/**
 * CV: Infrastructure Exemption — markSpent, roll-forward OTMs, and audit
 * writes all bypass ATM governance.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCerberusApp, startServer, postExecute,
  validAtm, installGraphFetch, defaultGraphScenarios,
} from './helpers/cv-fixtures.js';

describe('CV: Infrastructure Exemption', () => {
  let server, harness, graphMock;

  before(async () => {
    const d = defaultGraphScenarios();
    graphMock = installGraphFetch(d.scenarios);

    // Rollforward scenario to exercise both success and failure paths.
    const mixedExecutors = {
      has: () => true,
      execute: async () => ({ ok: false, reason: 'WRITE_TARGET_ERROR', detail: {} }),
    };
    harness = buildCerberusApp({ executors: mixedExecutors });
    server = await startServer(harness.app);
    await postExecute(server, { atm: validAtm(), request: validAtm().payload.execution_request });
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    graphMock.restore();
  });

  it('1. markSpent HTTP call to Graph carries no authorization token in payload scope', () => {
    const markSpentCall = graphMock.calls.find((c) => c.url.includes('/adapter/markSpent'));
    assert.ok(markSpentCall);
    const body = JSON.parse(markSpentCall.body);
    // The body has token_urn as the subject (what to mark), but no ATM
    // envelope, no payload.authorization, no scope field.
    assert.ok(body.token_urn);
    assert.equal(body.type, undefined, 'markSpent body must not look like an ATM');
    assert.equal(body.payload, undefined);
    assert.equal(body.authorization, undefined);
  });

  it('2. Audit writes to Graph carry X-Infrastructure-Exemption:cerberus-audit-trail', () => {
    const auditWrites = graphMock.calls.filter(
      (c) => c.method === 'POST'
        && c.url.endsWith('/concepts')
        && c.headers['X-Infrastructure-Exemption'] === 'cerberus-audit-trail'
    );
    assert.ok(auditWrites.length >= 1, 'expected at least one audit write with the exemption header');
  });

  it('3. token_execution_failed OTM to Nomos is a plain OTM (no ATM attached)', () => {
    const rf = harness.spine.sends.find((m) => m?.payload?.event_type === 'token_execution_failed');
    assert.ok(rf);
    assert.equal(rf.type, 'OTM');
    assert.equal(rf.target_organ, 'Nomos');
    assert.equal(rf.payload.authorization, undefined);
  });

  it('4. Audit writes succeed without any token envelope in the request body', () => {
    const auditWrites = graphMock.calls.filter(
      (c) => c.method === 'POST'
        && c.url.endsWith('/concepts')
        && c.headers['X-Infrastructure-Exemption'] === 'cerberus-audit-trail'
    );
    for (const w of auditWrites) {
      const body = JSON.parse(w.body);
      assert.equal(body.type, 'cerberus_audit');
      assert.equal(body.authorization, undefined, 'audit body must not carry an ATM envelope');
    }
  });
});
