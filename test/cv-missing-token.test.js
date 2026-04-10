/**
 * CV: Missing Token / Wrong Source — ATM envelope preconditions fail closed.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCerberusApp, startServer, postExecute,
  validAtm, validExecRequest, installGraphFetch, defaultGraphScenarios,
} from './helpers/cv-fixtures.js';

describe('CV: Missing Token / Wrong Source', () => {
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

  it('1. ATM without token_urn → 403 TOKEN_MISSING', async () => {
    const atm = {
      type: 'ATM',
      source_organ: 'Thalamus',
      payload: {}, // no token_urn
    };
    const res = await postExecute(server, { atm, request: validExecRequest() });
    assert.equal(res.status, 403);
    assert.equal(res.body.reason, 'TOKEN_MISSING');
  });

  it('2. ATM with source_organ !== Thalamus → 403 SOURCE_ORGAN_INVALID', async () => {
    const atm = validAtm({ source_organ: 'Arbiter' });
    const res = await postExecute(server, { atm, request: validExecRequest() });
    assert.equal(res.status, 403);
    assert.equal(res.body.reason, 'SOURCE_ORGAN_INVALID');
  });

  it('3. Both denials produce execution_denied OTM broadcasts', () => {
    const denials = harness.spine.sends.filter((m) => m?.payload?.event_type === 'execution_denied');
    assert.ok(denials.length >= 2);
    const reasons = denials.map((d) => d.payload.reason);
    assert.ok(reasons.includes('TOKEN_MISSING'));
    assert.ok(reasons.includes('SOURCE_ORGAN_INVALID'));
  });
});
