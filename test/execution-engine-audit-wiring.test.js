/**
 * Execution Engine — audit-wiring tests.
 *
 * A spy auditWriter records every call; tests assert the engine hits the
 * expected milestones in the expected order and with the expected payloads.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExecutionEngine } from '../lib/execution-engine.js';
import { createMemoryLogger } from '../lib/logger.js';
import { DENIAL } from '../lib/denial-reasons.js';

const CONFIG = { graphUrl: 'http://127.0.0.1:4020', requiredAtmSourceOrgan: 'Thalamus' };
const TOKEN_URN = 'urn:graphheight:authorization_token:audit';
const AP_REF    = 'urn:llm-ops:apm:ap-aw';
const RULING    = 'urn:llm-ops:ruling:ruling-aw';

function validAtm() {
  return { type: 'ATM', source_organ: 'Thalamus', target_organ: 'Cerberus', payload: { token_urn: TOKEN_URN } };
}
function validRequest() {
  return {
    action_type: 'graph_concept_upsert',
    targets: ['urn:t:a'],
    credential_name: 'graphheight-write',
    conditionState: {},
    payload: { concept_urn: 'urn:llm-ops:x', concept_type: 't', concept_data: {} },
  };
}
function tokenConceptFixture() {
  return {
    scope: { targets: ['urn:t:a'], action_types: ['graph_concept_upsert'], ttl_seconds: 3600, conditions: [] },
    issued_at: new Date().toISOString(),
    ap_reference: AP_REF,
    ruling_reference: RULING,
    urn_format_version: 'interim',
  };
}
function makeValidValidator() {
  return { validate: async () => ({ valid: true, token: tokenConceptFixture() }) };
}
function makeDenyingValidator(reason, detail = {}) {
  return { validate: async () => ({ valid: false, reason, detail }) };
}
function makeCredentialStore() {
  const releases = [];
  return {
    releases,
    acquire: () => ({ generation: 1, value: 'fake' }),
    release: (name, generation) => releases.push({ name, generation }),
  };
}
function makeExecutors({ ok = true } = {}) {
  return {
    has: () => true,
    execute: async () =>
      ok
        ? { ok: true, result: { urn: 'urn:llm-ops:x:y', status: 'created' } }
        : { ok: false, reason: 'WRITE_TARGET_ERROR', detail: { status: 500 } },
  };
}
function makeSpine() {
  return { broadcast: async () => {}, send: async () => {} };
}
function makeAuditWriterSpy({ throws = false } = {}) {
  const calls = [];
  const mkFn = (method) => async (data) => {
    if (throws) throw new Error('audit down');
    calls.push({ method, data });
    return { ok: true, urn: 'urn:llm-ops:cerberus_audit:fixture' };
  };
  return {
    calls,
    recordAttempt:           mkFn('recordAttempt'),
    recordDenied:            mkFn('recordDenied'),
    recordCommitted:         mkFn('recordCommitted'),
    recordCompleted:         mkFn('recordCompleted'),
    recordRolledForward:     mkFn('recordRolledForward'),
    recordCredentialRotated: mkFn('recordCredentialRotated'),
  };
}

function buildEngine(overrides = {}) {
  const logger = createMemoryLogger();
  const auditWriter = overrides.auditWriter ?? makeAuditWriterSpy();
  const engine = createExecutionEngine({
    config: CONFIG,
    validator: overrides.validator ?? makeValidValidator(),
    credentialStore: overrides.credentialStore ?? makeCredentialStore(),
    executors: overrides.executors ?? makeExecutors(),
    spine: overrides.spine ?? makeSpine(),
    logger,
    auditWriter,
    deps: { markSpent: overrides.markSpent ?? (async () => ({ status: 'spent', source: 'blockchain' })) },
  });
  return { engine, auditWriter, logger };
}

async function drain() {
  // Audit calls are fire-and-forget; let microtasks settle.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

describe('Execution Engine — audit wiring', () => {
  it('1. every /execute call produces exactly one recordAttempt (even denials)', async () => {
    const { engine, auditWriter } = buildEngine({
      validator: makeDenyingValidator(DENIAL.TOKEN_EXPIRED),
    });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    await drain();
    const attempts = auditWriter.calls.filter((c) => c.method === 'recordAttempt');
    assert.equal(attempts.length, 1);
  });

  it('2. a denied execution calls recordDenied exactly once; no recordCommitted, no recordCompleted', async () => {
    const { engine, auditWriter } = buildEngine({
      validator: makeDenyingValidator(DENIAL.TOKEN_SPENT, { source: 'blockchain' }),
    });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    await drain();
    const byMethod = (m) => auditWriter.calls.filter((c) => c.method === m).length;
    assert.equal(byMethod('recordDenied'), 1);
    assert.equal(byMethod('recordCommitted'), 0);
    assert.equal(byMethod('recordCompleted'), 0);
  });

  it('3. a successful execution calls recordAttempt, then recordCommitted, then recordCompleted in order', async () => {
    const { engine, auditWriter } = buildEngine();
    await engine.execute({ atm: validAtm(), request: validRequest() });
    await drain();
    const order = auditWriter.calls.map((c) => c.method);
    const idxAttempt   = order.indexOf('recordAttempt');
    const idxCommitted = order.indexOf('recordCommitted');
    const idxCompleted = order.indexOf('recordCompleted');
    assert.ok(idxAttempt !== -1 && idxCommitted !== -1 && idxCompleted !== -1);
    assert.ok(idxAttempt < idxCommitted);
    assert.ok(idxCommitted < idxCompleted);
    assert.equal(auditWriter.calls.filter((c) => c.method === 'recordRolledForward').length, 0);
  });

  it('4. a rollforward execution calls recordAttempt, recordCommitted, recordRolledForward (NOT recordCompleted)', async () => {
    const { engine, auditWriter } = buildEngine({ executors: makeExecutors({ ok: false }) });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    await drain();
    const byMethod = (m) => auditWriter.calls.filter((c) => c.method === m).length;
    assert.equal(byMethod('recordAttempt'), 1);
    assert.equal(byMethod('recordCommitted'), 1);
    assert.equal(byMethod('recordRolledForward'), 1);
    assert.equal(byMethod('recordCompleted'), 0);
  });

  it('5. fire-and-forget: a throwing audit writer does not break the execution result', async () => {
    const { engine } = buildEngine({ auditWriter: makeAuditWriterSpy({ throws: true }) });
    const result = await engine.execute({ atm: validAtm(), request: validRequest() });
    assert.equal(result.status, 'executed', 'audit failures must not break execution');
  });

  it('6. recordRolledForward includes failure_reason and rollforward_sent_to:Nomos', async () => {
    const { engine, auditWriter } = buildEngine({ executors: makeExecutors({ ok: false }) });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    await drain();
    const rf = auditWriter.calls.find((c) => c.method === 'recordRolledForward');
    assert.ok(rf);
    assert.equal(rf.data.failure_reason, 'WRITE_TARGET_ERROR');
    assert.equal(rf.data.rollforward_sent_to, 'Nomos');
  });

  it('7. recordCommitted includes spent_via (blockchain or concept-fallback)', async () => {
    const { engine, auditWriter } = buildEngine({
      markSpent: async () => ({ status: 'spent', source: 'concept-fallback' }),
    });
    await engine.execute({ atm: validAtm(), request: validRequest() });
    await drain();
    const c = auditWriter.calls.find((e) => e.method === 'recordCommitted');
    assert.ok(c);
    assert.equal(c.data.spent_via, 'concept-fallback');
  });

  it('8. TOKEN_MISSING denial (no token_urn) records audit with token_urn:null — no crash', async () => {
    // Validator stubs the denial; the engine should still pass token_urn:null to audit.
    const { engine, auditWriter } = buildEngine({
      validator: makeDenyingValidator(DENIAL.TOKEN_MISSING),
    });
    const result = await engine.execute({
      atm: { type: 'ATM', source_organ: 'Thalamus', payload: {} },  // no token_urn
      request: validRequest(),
    });
    assert.equal(result.status, 'denied');
    assert.equal(result.reason, DENIAL.TOKEN_MISSING);
    await drain();
    const denied = auditWriter.calls.find((c) => c.method === 'recordDenied');
    assert.ok(denied);
    assert.equal(denied.data.token_urn, null);
  });
});
