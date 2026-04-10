import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExecutionEngine } from '../lib/execution-engine.js';
import { createMemoryLogger } from '../lib/logger.js';

const CONFIG = {
  graphUrl: 'http://127.0.0.1:4020',
  requiredAtmSourceOrgan: 'Thalamus',
};

const TOKEN_URN = 'urn:graphheight:authorization_token:exec-test';
const AP_REF    = 'urn:llm-ops:apm:ap-1';
const RULING    = 'urn:llm-ops:ruling:ruling-1';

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
    payload: {
      concept_urn: 'urn:llm-ops:test:concept-1',
      concept_type: 'test_concept',
      concept_data: { key: 'value' },
    },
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

function makeValidator({ valid = true, reason = null, detail = null, token = tokenConceptFixture() } = {}) {
  return {
    validate: async () => valid
      ? { valid: true, token }
      : { valid: false, reason, detail },
  };
}

function makeCredentialStore({
  credential = { generation: 11, value: 'fixture-cerb-SECRET-0xabcdef01-value' },
  returnNull = false,
} = {}) {
  const releases = [];
  return {
    credential,
    releases,
    acquire: (_name) => returnNull ? null : credential,
    release: (name, generation) => releases.push({ name, generation }),
  };
}

function makeExecutors({
  ok = true,
  reason = 'WRITE_TARGET_ERROR',
  detail = { status: 500 },
  has = true,
  eventLog,
} = {}) {
  const calls = [];
  return {
    calls,
    execute: async (request, credential) => {
      calls.push({ request, credential });
      if (eventLog) eventLog.push('executor');
      return ok
        ? { ok: true, result: { urn: 'urn:llm-ops:test:concept-1', status: 'created' } }
        : { ok: false, reason, detail };
    },
    has: (_actionType) => has,
  };
}

function makeSpine({ broadcastThrows = false, sendThrows = false } = {}) {
  const broadcasts = [];
  const sends = [];
  return {
    broadcasts,
    sends,
    broadcast: async (msg) => {
      if (broadcastThrows) throw new Error('broadcast network error');
      broadcasts.push(msg);
    },
    send: async (msg) => {
      if (sendThrows) throw new Error('spine send failed');
      sends.push(msg);
    },
  };
}

function makeMarkSpent({ throws = false, eventLog } = {}) {
  const calls = [];
  const markSpent = async (graphUrl, tokenUrn, executionId) => {
    calls.push({ graphUrl, tokenUrn, executionId });
    if (eventLog) eventLog.push('markSpent');
    if (throws) throw new Error('graphheight down');
    return { status: 'spent', source: 'blockchain' };
  };
  return { markSpent, calls };
}

function buildEngine(overrides = {}) {
  const logger = createMemoryLogger();
  const validator = overrides.validator ?? makeValidator();
  const credentialStore = overrides.credentialStore ?? makeCredentialStore();
  const executors = overrides.executors ?? makeExecutors();
  const spine = overrides.spine ?? makeSpine();
  const { markSpent, calls: markSpentCalls } = overrides.markSpent ?? makeMarkSpent();

  const engine = createExecutionEngine({
    config: CONFIG,
    validator,
    credentialStore,
    executors,
    spine,
    logger,
    deps: { markSpent },
  });

  return { engine, logger, validator, credentialStore, executors, spine, markSpentCalls };
}

describe('Execution Engine', () => {
  // 1
  it('1. Invalid token → status denied, no markSpent, no executor', async () => {
    const { engine, markSpentCalls, executors } = buildEngine({
      validator: makeValidator({ valid: false, reason: 'TOKEN_SPENT', detail: { source: 'blockchain' } }),
    });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'denied');
    assert.equal(result.reason, 'TOKEN_SPENT');
    assert.equal(markSpentCalls.length, 0);
    assert.equal(executors.calls.length, 0);
  });

  // 2
  it('2. Credential not found → status denied, reason CREDENTIAL_UNAVAILABLE, no markSpent', async () => {
    const { engine, markSpentCalls, credentialStore } = buildEngine({
      credentialStore: makeCredentialStore({ returnNull: true }),
    });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'denied');
    assert.equal(result.reason, 'CREDENTIAL_UNAVAILABLE');
    assert.equal(markSpentCalls.length, 0);
    assert.equal(credentialStore.releases.length, 0); // nothing acquired → no release
  });

  // 3
  it('3. markSpent fails → status denied, reason GRAPHHEIGHT_UNREACHABLE, executor NOT called, credential released', async () => {
    const credentialStore = makeCredentialStore();
    const executors = makeExecutors();
    const { engine } = buildEngine({
      credentialStore,
      executors,
      markSpent: makeMarkSpent({ throws: true }),
    });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'denied');
    assert.equal(result.reason, 'GRAPHHEIGHT_UNREACHABLE');
    assert.equal(result.detail.step, 'markSpent');
    assert.equal(executors.calls.length, 0);
    assert.equal(credentialStore.releases.length, 1);
    assert.equal(credentialStore.releases[0].generation, credentialStore.credential.generation);
  });

  // 4
  it('4. Successful execution → status executed, broadcast sent, credential released', async () => {
    const credentialStore = makeCredentialStore();
    const executors = makeExecutors({ ok: true });
    const spine = makeSpine();
    const { engine, markSpentCalls } = buildEngine({ credentialStore, executors, spine });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'executed');
    assert.ok(result.result);
    assert.equal(markSpentCalls.length, 1);
    assert.equal(executors.calls.length, 1);
    assert.equal(spine.broadcasts.length, 1);
    assert.equal(spine.broadcasts[0].payload.event_type, 'execution_completed');
    assert.equal(credentialStore.releases.length, 1);
  });

  // 5
  it('5. Execution fails → rollforward OTM sent to Nomos, credential released', async () => {
    const credentialStore = makeCredentialStore();
    const executors = makeExecutors({ ok: false, reason: 'WRITE_TARGET_ERROR', detail: { status: 500 } });
    const spine = makeSpine();
    const { engine, markSpentCalls } = buildEngine({ credentialStore, executors, spine });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'execution_failed');
    assert.equal(result.reason, 'WRITE_TARGET_ERROR');
    assert.equal(result.rollforward_sent, true);
    assert.equal(markSpentCalls.length, 1);
    assert.equal(spine.sends.length, 1);
    assert.equal(spine.sends[0].target_organ, 'Nomos');
    assert.equal(spine.sends[0].payload.event_type, 'token_execution_failed');
    assert.equal(spine.sends[0].payload.original_token_urn, TOKEN_URN);
    assert.equal(credentialStore.releases.length, 1);
  });

  // 6
  it('6. Rollforward send fails → status still execution_failed, rollforward_send_failed logged', async () => {
    const executors = makeExecutors({ ok: false, reason: 'WRITE_TARGET_ERROR' });
    const spine = makeSpine({ sendThrows: true });
    const { engine, logger } = buildEngine({ executors, spine });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'execution_failed');
    assert.equal(result.rollforward_sent, true);
    assert.ok(logger.entries.find((e) => e.event === 'rollforward_send_failed'));
  });

  // 7
  it('7. Broadcast fails on success → status still executed, broadcast_failed logged', async () => {
    const executors = makeExecutors({ ok: true });
    const spine = makeSpine({ broadcastThrows: true });
    const { engine, logger } = buildEngine({ executors, spine });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'executed');
    assert.ok(logger.entries.find((e) => e.event === 'broadcast_failed'));
  });

  // 8
  it('8. Ordering invariant — markSpent resolves before executor is invoked', async () => {
    const eventLog = [];
    const markSpent = async () => {
      // Force a microtask so the relative ordering is observable
      await Promise.resolve();
      eventLog.push('markSpent');
      return { status: 'spent', source: 'blockchain' };
    };
    const executors = makeExecutors({ ok: true, eventLog });
    const { engine } = buildEngine({
      executors,
      markSpent: { markSpent, calls: [] },
    });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.deepEqual(eventLog, ['markSpent', 'executor']);
  });

  // 9
  it('9. Credential released on pre-SPENT deny (validator invalid)', async () => {
    const credentialStore = makeCredentialStore();
    const { engine } = buildEngine({
      validator: makeValidator({ valid: false, reason: 'TOKEN_EXPIRED', detail: {} }),
      credentialStore,
    });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    // Validator failed before we acquired — no release expected, no acquire happened
    assert.equal(credentialStore.releases.length, 0);
  });

  // 10
  it('10. Credential released on successful execute path (post-SPENT)', async () => {
    const credentialStore = makeCredentialStore();
    const { engine } = buildEngine({ credentialStore });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(credentialStore.releases.length, 1);
    assert.equal(credentialStore.releases[0].name, 'graphheight-write');
    assert.equal(credentialStore.releases[0].generation, credentialStore.credential.generation);
  });

  // 11
  it('11. Credential released on rollforward path (executor returns ok:false)', async () => {
    const credentialStore = makeCredentialStore();
    const executors = makeExecutors({ ok: false, reason: 'WRITE_TARGET_ERROR' });
    const { engine } = buildEngine({ credentialStore, executors });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(credentialStore.releases.length, 1);
  });

  // 12
  it('12. Credential released on markSpent failure', async () => {
    const credentialStore = makeCredentialStore();
    const { engine } = buildEngine({
      credentialStore,
      markSpent: makeMarkSpent({ throws: true }),
    });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(credentialStore.releases.length, 1);
  });

  // 13
  it('13. Execution ID is a unique URN per call', async () => {
    const { engine } = buildEngine();
    const r1 = await engine.execute({ atm: validAtm(), request: validRequest() });
    const r2 = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.notEqual(r1.execution_id, r2.execution_id);
  });

  // 14
  it('14. execution_id starts with urn:llm-ops:execution:', async () => {
    const { engine } = buildEngine();
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.match(result.execution_id, /^urn:llm-ops:execution:/);
  });

  // 15
  it('15. Unknown action_type in executors map → pre-SPENT deny, no rollforward, credential released', async () => {
    const credentialStore = makeCredentialStore();
    const executors = makeExecutors({ has: false });
    const spine = makeSpine();
    const { engine, markSpentCalls } = buildEngine({
      credentialStore,
      executors,
      spine,
    });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'denied');
    assert.equal(result.reason, 'UNKNOWN_ACTION_TYPE');
    assert.equal(markSpentCalls.length, 0, 'markSpent must NOT be called');
    assert.equal(spine.sends.length, 0, 'no rollforward — token is untouched');
    assert.equal(credentialStore.releases.length, 1, 'credential released explicitly pre-SPENT');
    assert.equal(executors.calls.length, 0);
  });

  // 16
  it('16. Missing credential_name in request → denial before SPENT, no markSpent, no release (no acquire)', async () => {
    const credentialStore = makeCredentialStore();
    const { engine, markSpentCalls } = buildEngine({ credentialStore });
    const request = validRequest();
    delete request.credential_name;
    const result = await engine.execute({ atm: validAtm(), request });
    assert.equal(result.status, 'denied');
    assert.equal(result.reason, 'CREDENTIAL_UNAVAILABLE');
    assert.equal(markSpentCalls.length, 0);
    assert.equal(credentialStore.releases.length, 0);
  });

  // 17
  it('17. Logger emits token_spent + execution_completed on success path', async () => {
    const { engine, logger } = buildEngine();
    await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.ok(logger.entries.find((e) => e.event === 'token_spent'));
    assert.ok(logger.entries.find((e) => e.event === 'execution_completed'));
  });

  // 18
  it('18. Logger emits token_spent + execution_failed_rollforward on rollforward path', async () => {
    const executors = makeExecutors({ ok: false, reason: 'WRITE_TARGET_ERROR' });
    const { engine, logger } = buildEngine({ executors });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.ok(logger.entries.find((e) => e.event === 'token_spent'));
    assert.ok(logger.entries.find((e) => e.event === 'execution_failed_rollforward'));
  });

  // 19
  it('19. No credential value appears in logger, result, or OTM envelopes (any path)', async () => {
    const credentialStore = makeCredentialStore();
    const executors = makeExecutors({ ok: false, reason: 'WRITE_TARGET_ERROR' });
    const spine = makeSpine();
    const { engine, logger } = buildEngine({ credentialStore, executors, spine });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    const serializedLogs = JSON.stringify(logger.entries);
    const serializedResult = JSON.stringify(result);
    const serializedSends = JSON.stringify(spine.sends);
    const secret = credentialStore.credential.value;
    assert.equal(serializedLogs.includes(secret), false, 'credential value in logger');
    assert.equal(serializedResult.includes(secret), false, 'credential value in result');
    assert.equal(serializedSends.includes(secret), false, 'credential value in rollforward OTM');
  });
});
