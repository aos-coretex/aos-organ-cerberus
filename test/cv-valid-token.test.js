/**
 * CV: Valid Token — happy path.
 * Fresh token, successful SPENT, successful executor, successful broadcast.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCerberusApp, startServer, postExecute,
  validAtm, installGraphFetch, defaultGraphScenarios, TOKEN_URN,
} from './helpers/cv-fixtures.js';

describe('CV: Valid Token', () => {
  let server, harness, graphMock, state;

  before(async () => {
    const d = defaultGraphScenarios();
    state = d.state;
    graphMock = installGraphFetch(d.scenarios);
    harness = buildCerberusApp();
    server = await startServer(harness.app);
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    graphMock.restore();
  });

  it('1. POST /execute with valid ATM → 200 status executed', async () => {
    const res = await postExecute(server, { atm: validAtm(), request: validAtm().payload.execution_request });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'executed');
  });

  it('2. Response includes execution_id with execution URN prefix', async () => {
    const res = await postExecute(server, { atm: validAtm(), request: validAtm().payload.execution_request });
    assert.match(res.body.execution_id, /^urn:llm-ops:execution:/);
  });

  it('3. Graph received markSpent for the token URN', async () => {
    const markSpentCalls = graphMock.calls.filter((c) => c.url.includes('/adapter/markSpent'));
    assert.ok(markSpentCalls.length >= 1, 'no markSpent call recorded');
    const body = JSON.parse(markSpentCalls[0].body);
    assert.ok(body.token_urn);
    assert.equal(body.executor, 'Cerberus');
  });

  it('4. Graph received POST /concepts for the target write', async () => {
    const writeCalls = graphMock.calls.filter(
      (c) => c.method === 'POST' && c.url.endsWith('/concepts')
    );
    // At minimum: 1 executor write + several audit writes
    assert.ok(writeCalls.length >= 1, 'no /concepts POST recorded');
  });

  it('5. Spine received execution_completed OTM broadcast', async () => {
    const completions = harness.spine.sends.filter(
      (m) => m?.payload?.event_type === 'execution_completed'
    );
    assert.ok(completions.length >= 1, 'no execution_completed broadcast');
    assert.equal(completions[0].target_organ, '*');
    assert.equal(completions[0].source_organ, 'Cerberus');
  });
});
