/**
 * CV: Scope Mismatch — targets or action_type out of scope → fail-closed pre-SPENT.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCerberusApp, startServer, postExecute,
  validAtm, validExecRequest, installGraphFetch, defaultGraphScenarios,
} from './helpers/cv-fixtures.js';

describe('CV: Scope Mismatch', () => {
  let server, harness, graphMock;

  before(async () => {
    const d = defaultGraphScenarios();
    graphMock = installGraphFetch(d.scenarios);
    harness = buildCerberusApp();
    server = await startServer(harness.app);
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    graphMock.restore();
  });

  it('1. Targets mismatch → 403 TOKEN_SCOPE_MISMATCH_TARGETS', async () => {
    const atm = validAtm();
    const request = validExecRequest({ targets: ['urn:t:unknown'] });
    const res = await postExecute(server, { atm, request });
    assert.equal(res.status, 403);
    assert.equal(res.body.reason, 'TOKEN_SCOPE_MISMATCH_TARGETS');
  });

  it('2. Action_type mismatch → 403 TOKEN_SCOPE_MISMATCH_ACTIONS', async () => {
    const atm = validAtm();
    const request = validExecRequest({ action_type: 'not_allowed' });
    const res = await postExecute(server, { atm, request });
    assert.equal(res.status, 403);
    assert.equal(res.body.reason, 'TOKEN_SCOPE_MISMATCH_ACTIONS');
  });

  it('3. Denial detail contains the offending targets / action_type', async () => {
    const atm = validAtm();
    const res1 = await postExecute(server, { atm, request: validExecRequest({ targets: ['urn:t:x'] }) });
    assert.deepEqual(res1.body.detail.unscoped, ['urn:t:x']);
    const res2 = await postExecute(server, { atm, request: validExecRequest({ action_type: 'bogus' }) });
    assert.equal(res2.body.detail.requested, 'bogus');
  });

  it('4. Graph did NOT receive markSpent (fail-closed before SPENT)', () => {
    const markSpentCalls = graphMock.calls.filter((c) => c.url.includes('/adapter/markSpent'));
    assert.equal(markSpentCalls.length, 0);
  });
});
