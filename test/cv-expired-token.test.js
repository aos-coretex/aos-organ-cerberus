/**
 * CV: Expired Token — token past its TTL window is denied with TOKEN_EXPIRED.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCerberusApp, startServer, postExecute,
  validAtm, installGraphFetch, defaultGraphScenarios, expiredTokenConcept,
} from './helpers/cv-fixtures.js';

describe('CV: Expired Token', () => {
  let server, harness, graphMock;

  before(async () => {
    const d = defaultGraphScenarios({ tokenConcept: expiredTokenConcept() });
    graphMock = installGraphFetch(d.scenarios);
    harness = buildCerberusApp();
    server = await startServer(harness.app);
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    graphMock.restore();
  });

  it('1. POST /execute with expired token → 403 denied TOKEN_EXPIRED', async () => {
    const res = await postExecute(server, { atm: validAtm(), request: validAtm().payload.execution_request });
    assert.equal(res.status, 403);
    assert.equal(res.body.status, 'denied');
    assert.equal(res.body.reason, 'TOKEN_EXPIRED');
  });

  it('2. Graph did NOT receive markSpent (token untouched)', () => {
    const markSpentCalls = graphMock.calls.filter((c) => c.url.includes('/adapter/markSpent'));
    assert.equal(markSpentCalls.length, 0, 'markSpent should not run on expired token');
  });

  it('3. Spine received execution_denied OTM broadcast with reason TOKEN_EXPIRED', () => {
    const denials = harness.spine.sends.filter((m) => m?.payload?.event_type === 'execution_denied');
    assert.ok(denials.length >= 1);
    assert.equal(denials[0].payload.reason, 'TOKEN_EXPIRED');
  });
});
