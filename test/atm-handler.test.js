/**
 * ATM Handler tests — spy execution engine.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createAtmHandler } from '../handlers/atm-handler.js';
import { createMemoryLogger } from '../lib/logger.js';

function makeEngineSpy({ result, throws = false } = {}) {
  const calls = [];
  return {
    calls,
    execute: async ({ atm, request }) => {
      calls.push({ atm, request });
      if (throws) throw new Error('engine boom');
      return result ?? {
        execution_id: 'urn:llm-ops:execution:stub',
        token_urn: atm?.payload?.token_urn ?? null,
        status: 'executed',
        result: { urn: 'urn:llm-ops:x:y', status: 'created' },
      };
    },
  };
}

function validExecRequest() {
  return {
    action_type: 'graph_concept_upsert',
    targets: ['urn:t:a'],
    credential_name: 'graphheight-write',
    payload: {},
    conditionState: {},
  };
}
function validAtm(overrides = {}) {
  return {
    type: 'ATM',
    source_organ: 'Thalamus',
    target_organ: 'Cerberus',
    message_id: 'urn:llm-ops:atm:msg-1',
    timestamp: new Date().toISOString(),
    payload: {
      token_urn: 'urn:graphheight:authorization_token:t1',
      execution_request: validExecRequest(),
    },
    ...overrides,
  };
}

describe('ATM Handler', () => {
  it('1. Non-ATM message → handled:false not_atm, engine NOT called', async () => {
    const engine = makeEngineSpy();
    const handler = createAtmHandler({ executionEngine: engine, logger: createMemoryLogger() });
    const res = await handler.handle({ type: 'OTM' });
    assert.deepEqual(res, { handled: false, reason: 'not_atm' });
    assert.equal(engine.calls.length, 0);
  });

  it('2. ATM with wrong source_organ → rejected, engine NOT called', async () => {
    const engine = makeEngineSpy();
    const handler = createAtmHandler({ executionEngine: engine, logger: createMemoryLogger() });
    const res = await handler.handle(validAtm({ source_organ: 'Arbiter' }));
    assert.equal(res.handled, false);
    assert.equal(res.reason, 'source_organ_invalid');
    assert.equal(engine.calls.length, 0);
  });

  it('3. ATM without payload.execution_request → rejected, engine NOT called', async () => {
    const engine = makeEngineSpy();
    const handler = createAtmHandler({ executionEngine: engine, logger: createMemoryLogger() });
    const res = await handler.handle({
      type: 'ATM',
      source_organ: 'Thalamus',
      message_id: 'urn:llm-ops:atm:msg-2',
      payload: { token_urn: 'urn:graphheight:authorization_token:t2' },
    });
    assert.equal(res.handled, false);
    assert.equal(res.reason, 'missing_execution_request');
    assert.equal(engine.calls.length, 0);
  });

  it('4. Valid ATM → engine called with { atm, request: execRequest }', async () => {
    const engine = makeEngineSpy();
    const handler = createAtmHandler({ executionEngine: engine, logger: createMemoryLogger() });
    const atm = validAtm();
    await handler.handle(atm);
    assert.equal(engine.calls.length, 1);
    assert.equal(engine.calls[0].atm, atm);
    assert.deepEqual(engine.calls[0].request, atm.payload.execution_request);
  });

  it('5. Engine returns denied → handler returns handled:true with denied result', async () => {
    const engine = makeEngineSpy({
      result: { execution_id: 'urn:llm-ops:execution:d', status: 'denied', reason: 'TOKEN_EXPIRED' },
    });
    const handler = createAtmHandler({ executionEngine: engine, logger: createMemoryLogger() });
    const res = await handler.handle(validAtm());
    assert.equal(res.handled, true);
    assert.equal(res.result.status, 'denied');
    assert.equal(res.result.reason, 'TOKEN_EXPIRED');
  });

  it('6. Engine returns executed → handler returns handled:true with executed result', async () => {
    const engine = makeEngineSpy();
    const handler = createAtmHandler({ executionEngine: engine, logger: createMemoryLogger() });
    const res = await handler.handle(validAtm());
    assert.equal(res.handled, true);
    assert.equal(res.result.status, 'executed');
  });

  it('7. Engine throws → handler re-throws (Spine dead-letter policy)', async () => {
    const engine = makeEngineSpy({ throws: true });
    const handler = createAtmHandler({ executionEngine: engine, logger: createMemoryLogger() });
    await assert.rejects(handler.handle(validAtm()), /engine boom/);
  });

  it('8. Logger emits atm_dispatched with message_id and execution_id', async () => {
    const engine = makeEngineSpy();
    const logger = createMemoryLogger();
    const handler = createAtmHandler({ executionEngine: engine, logger });
    await handler.handle(validAtm());
    const entry = logger.entries.find((e) => e.event === 'atm_dispatched');
    assert.ok(entry, 'atm_dispatched not logged');
    assert.equal(entry.message_id, 'urn:llm-ops:atm:msg-1');
    assert.equal(entry.execution_id, 'urn:llm-ops:execution:stub');
    assert.equal(entry.status, 'executed');
  });
});
