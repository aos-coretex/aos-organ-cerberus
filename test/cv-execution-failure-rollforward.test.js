/**
 * CV: Execution Failure → Roll-Forward (per RFI-1 Q1 Option C).
 *
 * Valid token, successful SPENT marking, but the executor fails at the
 * target system. Cerberus emits a directed token_execution_failed OTM to
 * Nomos, keeps the token SPENT (one-shot semantics), and returns 202.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCerberusApp, startServer, postExecute,
  validAtm, installGraphFetch, defaultGraphScenarios,
} from './helpers/cv-fixtures.js';

describe('CV: Execution Failure → Roll-Forward', () => {
  let server, harness, graphMock;
  // Track ordering (markSpent must fire before executor is called).
  const order = [];

  before(async () => {
    const d = defaultGraphScenarios();
    // Override markSpent to record ordering.
    const original = d.scenarios['/adapter/markSpent'];
    d.scenarios['/adapter/markSpent'] = (url, opts) => {
      order.push('markSpent');
      return original(url, opts);
    };
    graphMock = installGraphFetch(d.scenarios);

    // Fake executor that fails after Cerberus commits SPENT.
    const failingExecutors = {
      has: () => true,
      execute: async () => {
        order.push('executor');
        return { ok: false, reason: 'WRITE_TARGET_ERROR', detail: { status: 500 } };
      },
    };
    harness = buildCerberusApp({ executors: failingExecutors });
    server = await startServer(harness.app);
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    graphMock.restore();
  });

  it('1. POST /execute → 202 status execution_failed rollforward_sent:true', async () => {
    const res = await postExecute(server, { atm: validAtm(), request: validAtm().payload.execution_request });
    assert.equal(res.status, 202);
    assert.equal(res.body.status, 'execution_failed');
    assert.equal(res.body.rollforward_sent, true);
  });

  it('2. markSpent ran BEFORE the executor (ordering invariant)', () => {
    assert.deepEqual(order, ['markSpent', 'executor']);
  });

  it('3. Spine received a directed OTM with target_organ:Nomos, payload.event_type:token_execution_failed', () => {
    const rf = harness.spine.sends.find(
      (m) => m?.target_organ === 'Nomos' && m?.payload?.event_type === 'token_execution_failed'
    );
    assert.ok(rf, 'token_execution_failed OTM not sent to Nomos');
  });

  it('4. Roll-forward OTM payload contains original_token_urn, ap_ref, ruling_ref, execution_id, failure_reason', () => {
    const rf = harness.spine.sends.find(
      (m) => m?.payload?.event_type === 'token_execution_failed'
    );
    assert.ok(rf.payload.original_token_urn);
    assert.ok(rf.payload.ap_ref);
    assert.ok(rf.payload.ruling_ref);
    assert.ok(rf.payload.execution_id);
    assert.equal(rf.payload.failure_reason, 'WRITE_TARGET_ERROR');
  });

  it('5. Only ONE markSpent call across the full scenario (no re-mark)', () => {
    const markSpentCalls = graphMock.calls.filter((c) => c.url.includes('/adapter/markSpent'));
    assert.equal(markSpentCalls.length, 1);
  });

  it('6. Subsequent POST /execute with same token → 403 TOKEN_SPENT (roll-forward did not restore)', async () => {
    const res = await postExecute(server, { atm: validAtm(), request: validAtm().payload.execution_request });
    assert.equal(res.status, 403);
    assert.equal(res.body.reason, 'TOKEN_SPENT');
  });
});
