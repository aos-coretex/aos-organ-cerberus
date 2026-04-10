/**
 * CV: Already SPENT — replay attempt is denied with TOKEN_SPENT.
 * First call succeeds; second call with the same token must fail closed.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCerberusApp, startServer, postExecute,
  validAtm, installGraphFetch, defaultGraphScenarios,
} from './helpers/cv-fixtures.js';

describe('CV: Already SPENT', () => {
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

  it('1. First POST /execute → 200 executed', async () => {
    const res = await postExecute(server, { atm: validAtm(), request: validAtm().payload.execution_request });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'executed');
  });

  it('2. Second POST /execute with same token → 403 denied TOKEN_SPENT', async () => {
    const res = await postExecute(server, { atm: validAtm(), request: validAtm().payload.execution_request });
    assert.equal(res.status, 403);
    assert.equal(res.body.reason, 'TOKEN_SPENT');
  });

  it('3. Second call did NOT trigger a second markSpent', () => {
    const markSpentCalls = graphMock.calls.filter((c) => c.url.includes('/adapter/markSpent'));
    assert.equal(markSpentCalls.length, 1, 'markSpent should only fire once across both calls');
  });

  it('4. Second call did NOT trigger a second executor write', () => {
    // Executor writes land on POST /concepts (bare). Audit writes also POST /concepts
    // but carry X-Infrastructure-Exemption; filter to non-audit writes only.
    const executorWrites = graphMock.calls.filter((c) => {
      if (c.method !== 'POST') return false;
      if (!c.url.endsWith('/concepts')) return false;
      return c.headers['X-Infrastructure-Exemption'] !== 'cerberus-audit-trail';
    });
    assert.equal(executorWrites.length, 1, 'executor should only write once');
  });
});
