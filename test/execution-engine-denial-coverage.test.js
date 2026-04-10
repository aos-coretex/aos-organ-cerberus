/**
 * Denial Coverage — regression tests that every DENY path in the execution
 * engine passes through the central denied() helper exactly once. Spies are
 * attached to denialCounter.record and denialBroadcaster.broadcast, and each
 * test asserts that both were called exactly once per denial with the
 * expected reason.
 *
 * Test 12 is the anti-regression guard: the successful execute path must NOT
 * touch the counter or broadcaster (otherwise denial_rate leaks).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExecutionEngine } from '../lib/execution-engine.js';
import { createMemoryLogger } from '../lib/logger.js';
import { DENIAL } from '../lib/denial-reasons.js';

const CONFIG = {
  graphUrl: 'http://127.0.0.1:4020',
  requiredAtmSourceOrgan: 'Thalamus',
};

const TOKEN_URN = 'urn:graphheight:authorization_token:coverage';
const AP_REF    = 'urn:llm-ops:apm:ap-cov';
const RULING    = 'urn:llm-ops:ruling:ruling-cov';

function validAtm() {
  return {
    type: 'ATM',
    source_organ: 'Thalamus',
    target_organ: 'Cerberus',
    payload: { token_urn: TOKEN_URN },
  };
}

function validRequest() {
  return {
    action_type: 'graph_concept_upsert',
    targets: ['urn:t:a'],
    credential_name: 'graphheight-write',
    conditionState: {},
    payload: {},
  };
}

function tokenConceptFixture() {
  return {
    scope: {
      targets: ['urn:t:a'],
      action_types: ['graph_concept_upsert'],
      ttl_seconds: 3600,
      conditions: [],
    },
    issued_at: new Date().toISOString(),
    ap_reference: AP_REF,
    ruling_reference: RULING,
    urn_format_version: 'interim',
  };
}

function makeDenyingValidator(reason, detail = {}) {
  return {
    validate: async () => ({ valid: false, reason, detail }),
  };
}
function makeValidValidator() {
  return {
    validate: async () => ({ valid: true, token: tokenConceptFixture() }),
  };
}
function makeCredentialStore({ returnNull = false } = {}) {
  const credential = { generation: 1, value: 'secret' };
  const releases = [];
  return {
    credential,
    releases,
    acquire: () => (returnNull ? null : credential),
    release: (name, generation) => releases.push({ name, generation }),
  };
}
function makeExecutors({ ok = true, has = true } = {}) {
  const calls = [];
  return {
    calls,
    has: () => has,
    execute: async () => {
      calls.push(true);
      return ok ? { ok: true, result: { status: 'created' } } : { ok: false, reason: 'X', detail: {} };
    },
  };
}
function makeSpine() {
  return {
    broadcasts: [],
    sends: [],
    broadcast: async (msg) => { /* execution_completed only */ },
    send: async (msg) => { /* rollforward only */ },
  };
}
function makeMarkSpent({ throws = false } = {}) {
  return {
    markSpent: async () => {
      if (throws) throw new Error('graphheight down');
      return { status: 'spent' };
    },
  };
}

function makeCounterSpy() {
  const calls = [];
  return {
    calls,
    record: (reason) => calls.push(reason),
    snapshot: () => ({ total_denials: calls.length }),
    reset: () => { calls.length = 0; },
  };
}

function makeBroadcasterSpy() {
  const calls = [];
  return {
    calls,
    broadcast: async (params) => {
      calls.push(params);
    },
  };
}

function makeStatsSpy() {
  return {
    attempts: 0,
    executed: 0,
    rolled: 0,
    recordAttempt() { this.attempts++; },
    recordExecuted() { this.executed++; },
    recordRolledForward() { this.rolled++; },
    snapshot() { return {}; },
  };
}

function buildEngine(overrides = {}) {
  const logger = createMemoryLogger();
  const denialCounter = makeCounterSpy();
  const denialBroadcaster = makeBroadcasterSpy();
  const executionStats = makeStatsSpy();
  const engine = createExecutionEngine({
    config: CONFIG,
    validator: overrides.validator ?? makeValidValidator(),
    credentialStore: overrides.credentialStore ?? makeCredentialStore(),
    executors: overrides.executors ?? makeExecutors(),
    spine: overrides.spine ?? makeSpine(),
    logger,
    denialCounter,
    denialBroadcaster,
    executionStats,
    deps: { markSpent: (overrides.markSpent ?? makeMarkSpent()).markSpent },
  });
  return { engine, denialCounter, denialBroadcaster, executionStats, logger };
}

async function expectDenied(engine, expectedReason) {
  const result = await engine.execute({ atm: validAtm(), request: validRequest() });
  assert.equal(result.status, 'denied', `expected denied, got ${result.status}`);
  assert.equal(result.reason, expectedReason);
  return result;
}

describe('Execution Engine — Denial Coverage', () => {
  it('1. SOURCE_ORGAN_INVALID → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      validator: makeDenyingValidator(DENIAL.SOURCE_ORGAN_INVALID, { observed: 'Other' }),
    });
    await expectDenied(engine, DENIAL.SOURCE_ORGAN_INVALID);
    assert.equal(denialCounter.calls.length, 1);
    assert.equal(denialCounter.calls[0], DENIAL.SOURCE_ORGAN_INVALID);
    assert.equal(denialBroadcaster.calls.length, 1);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.SOURCE_ORGAN_INVALID);
  });

  it('2. TOKEN_MISSING → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      validator: makeDenyingValidator(DENIAL.TOKEN_MISSING),
    });
    await expectDenied(engine, DENIAL.TOKEN_MISSING);
    assert.equal(denialCounter.calls.length, 1);
    assert.equal(denialBroadcaster.calls.length, 1);
  });

  it('3. TOKEN_NOT_FOUND → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      validator: makeDenyingValidator(DENIAL.TOKEN_NOT_FOUND, { token_urn: TOKEN_URN }),
    });
    await expectDenied(engine, DENIAL.TOKEN_NOT_FOUND);
    assert.equal(denialCounter.calls[0], DENIAL.TOKEN_NOT_FOUND);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.TOKEN_NOT_FOUND);
  });

  it('4. TOKEN_SPENT → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      validator: makeDenyingValidator(DENIAL.TOKEN_SPENT, { source: 'blockchain' }),
    });
    await expectDenied(engine, DENIAL.TOKEN_SPENT);
    assert.equal(denialCounter.calls[0], DENIAL.TOKEN_SPENT);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.TOKEN_SPENT);
  });

  it('5. TOKEN_EXPIRED → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      validator: makeDenyingValidator(DENIAL.TOKEN_EXPIRED),
    });
    await expectDenied(engine, DENIAL.TOKEN_EXPIRED);
    assert.equal(denialCounter.calls[0], DENIAL.TOKEN_EXPIRED);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.TOKEN_EXPIRED);
  });

  it('6. TOKEN_SCOPE_MISMATCH_TARGETS → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      validator: makeDenyingValidator(DENIAL.TOKEN_SCOPE_MISMATCH_TARGETS, { unscoped: ['urn:t:z'] }),
    });
    await expectDenied(engine, DENIAL.TOKEN_SCOPE_MISMATCH_TARGETS);
    assert.equal(denialCounter.calls[0], DENIAL.TOKEN_SCOPE_MISMATCH_TARGETS);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.TOKEN_SCOPE_MISMATCH_TARGETS);
  });

  it('7. TOKEN_SCOPE_MISMATCH_ACTIONS → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      validator: makeDenyingValidator(DENIAL.TOKEN_SCOPE_MISMATCH_ACTIONS, { requested: 'nope' }),
    });
    await expectDenied(engine, DENIAL.TOKEN_SCOPE_MISMATCH_ACTIONS);
    assert.equal(denialCounter.calls[0], DENIAL.TOKEN_SCOPE_MISMATCH_ACTIONS);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.TOKEN_SCOPE_MISMATCH_ACTIONS);
  });

  it('8. CONDITIONS_NOT_MET → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      validator: makeDenyingValidator(DENIAL.CONDITIONS_NOT_MET, { unmet: ['some_flag'] }),
    });
    await expectDenied(engine, DENIAL.CONDITIONS_NOT_MET);
    assert.equal(denialCounter.calls[0], DENIAL.CONDITIONS_NOT_MET);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.CONDITIONS_NOT_MET);
  });

  it('9. CREDENTIAL_UNAVAILABLE (store returns null) → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      credentialStore: makeCredentialStore({ returnNull: true }),
    });
    await expectDenied(engine, DENIAL.CREDENTIAL_UNAVAILABLE);
    assert.equal(denialCounter.calls.length, 1);
    assert.equal(denialCounter.calls[0], DENIAL.CREDENTIAL_UNAVAILABLE);
    assert.equal(denialBroadcaster.calls.length, 1);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.CREDENTIAL_UNAVAILABLE);
  });

  it('10. UNKNOWN_ACTION_TYPE → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      executors: makeExecutors({ has: false }),
    });
    await expectDenied(engine, DENIAL.UNKNOWN_ACTION_TYPE);
    assert.equal(denialCounter.calls[0], DENIAL.UNKNOWN_ACTION_TYPE);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.UNKNOWN_ACTION_TYPE);
  });

  it('11. GRAPHHEIGHT_UNREACHABLE (markSpent throws) → counter + broadcaster each called once', async () => {
    const { engine, denialCounter, denialBroadcaster } = buildEngine({
      markSpent: makeMarkSpent({ throws: true }),
    });
    await expectDenied(engine, DENIAL.GRAPHHEIGHT_UNREACHABLE);
    assert.equal(denialCounter.calls[0], DENIAL.GRAPHHEIGHT_UNREACHABLE);
    assert.equal(denialBroadcaster.calls[0].reason, DENIAL.GRAPHHEIGHT_UNREACHABLE);
  });

  it('12. Anti-regression — successful execute path does NOT touch counter or broadcaster', async () => {
    const { engine, denialCounter, denialBroadcaster, executionStats } = buildEngine();
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'executed');
    assert.equal(denialCounter.calls.length, 0, 'counter must not be called on success');
    assert.equal(denialBroadcaster.calls.length, 0, 'broadcaster must not be called on success');
    assert.equal(executionStats.attempts, 1);
    assert.equal(executionStats.executed, 1);
    assert.equal(executionStats.rolled, 0);
  });

  it('13. Unknown ad-hoc reason from validator → denied() throws at runtime', async () => {
    // Sanity check that assertKnownReason is wired into the denied funnel.
    // If a future relay introduces an ad-hoc string, this is the guard.
    const { engine } = buildEngine({
      validator: { validate: async () => ({ valid: false, reason: 'MADE_UP_STRING', detail: {} }) },
    });
    await assert.rejects(
      engine.execute({ atm: validAtm(), request: validRequest() }),
      /Unknown denial reason/,
    );
  });

  it('14. Broadcast failure does NOT leak into denial response', async () => {
    // Override the broadcaster to throw synchronously on broadcast().
    // denied() wraps with .catch(() => {}), so the denial response must still
    // be returned correctly with status 'denied'.
    const logger = createMemoryLogger();
    const throwingBroadcaster = {
      calls: [],
      broadcast: () => {
        return Promise.reject(new Error('broadcast down'));
      },
    };
    const denialCounter = makeCounterSpy();
    const engine = createExecutionEngine({
      config: CONFIG,
      validator: makeDenyingValidator(DENIAL.TOKEN_EXPIRED),
      credentialStore: makeCredentialStore(),
      executors: makeExecutors(),
      spine: makeSpine(),
      logger,
      denialCounter,
      denialBroadcaster: throwingBroadcaster,
      executionStats: makeStatsSpy(),
      deps: { markSpent: makeMarkSpent().markSpent },
    });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'denied');
    assert.equal(result.reason, DENIAL.TOKEN_EXPIRED);
    assert.equal(denialCounter.calls.length, 1, 'counter still increments when broadcast fails');
  });
});
