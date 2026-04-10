/**
 * Spine command dispatcher tests.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSpineCommandHandler } from '../handlers/spine-commands.js';
import { createMemoryLogger } from '../lib/logger.js';

function makeAtmHandlerSpy({ result } = {}) {
  const calls = [];
  return {
    calls,
    handle: async (message) => {
      calls.push(message);
      return result ?? { handled: true, result: { status: 'executed' } };
    },
  };
}

function makeRotationHandlerSpy({ result } = {}) {
  const calls = [];
  const fn = async (payload) => {
    calls.push(payload);
    return result ?? { rotated: true, generation: 7 };
  };
  return Object.assign(fn, { calls });
}

describe('Spine Command Dispatcher', () => {
  it('1. ATM delegated to atmHandler', async () => {
    const atmHandler = makeAtmHandlerSpy();
    const rotationHandler = makeRotationHandlerSpy();
    const dispatcher = createSpineCommandHandler({ atmHandler, rotationHandler, logger: createMemoryLogger() });
    const atm = { type: 'ATM', source_organ: 'Thalamus', payload: {} };
    await dispatcher.handle(atm);
    assert.equal(atmHandler.calls.length, 1);
    assert.equal(rotationHandler.calls.length, 0);
  });

  it('2. OTM credential_rotation_notification delegated to rotationHandler', async () => {
    const atmHandler = makeAtmHandlerSpy();
    const rotationHandler = makeRotationHandlerSpy();
    const dispatcher = createSpineCommandHandler({ atmHandler, rotationHandler, logger: createMemoryLogger() });
    const message = {
      type: 'OTM',
      payload: { event_type: 'credential_rotation_notification', credential_name: 'graphheight-write' },
    };
    const res = await dispatcher.handle(message);
    assert.equal(atmHandler.calls.length, 0);
    assert.equal(rotationHandler.calls.length, 1);
    assert.equal(rotationHandler.calls[0].credential_name, 'graphheight-write');
    assert.equal(res.handled, true);
    assert.deepEqual(res.result, { rotated: true, generation: 7 });
  });

  it('3. OTM with unknown event_type → handled:false unhandled_event_type + logged', async () => {
    const atmHandler = makeAtmHandlerSpy();
    const rotationHandler = makeRotationHandlerSpy();
    const logger = createMemoryLogger();
    const dispatcher = createSpineCommandHandler({ atmHandler, rotationHandler, logger });
    const res = await dispatcher.handle({
      type: 'OTM',
      message_id: 'urn:llm-ops:otm:x',
      payload: { event_type: 'something_else' },
    });
    assert.equal(res.handled, false);
    assert.equal(res.reason, 'unhandled_event_type');
    assert.ok(logger.entries.find((e) => e.event === 'otm_unhandled'));
  });

  it('4. Unknown message type → handled:false unknown_type + logged', async () => {
    const atmHandler = makeAtmHandlerSpy();
    const rotationHandler = makeRotationHandlerSpy();
    const logger = createMemoryLogger();
    const dispatcher = createSpineCommandHandler({ atmHandler, rotationHandler, logger });
    const res = await dispatcher.handle({ type: 'APM' });
    assert.equal(res.handled, false);
    assert.equal(res.reason, 'unknown_type');
    assert.ok(logger.entries.find((e) => e.event === 'spine_message_unknown_type'));
  });

  it('5. Null message → handled:false null_message without crash', async () => {
    const atmHandler = makeAtmHandlerSpy();
    const rotationHandler = makeRotationHandlerSpy();
    const dispatcher = createSpineCommandHandler({ atmHandler, rotationHandler, logger: createMemoryLogger() });
    const res = await dispatcher.handle(null);
    assert.equal(res.handled, false);
    assert.equal(res.reason, 'null_message');
  });

  it('6. atmHandler result propagates through the dispatcher', async () => {
    const atmHandler = makeAtmHandlerSpy({
      result: { handled: true, result: { status: 'denied', reason: 'TOKEN_SPENT' } },
    });
    const rotationHandler = makeRotationHandlerSpy();
    const dispatcher = createSpineCommandHandler({ atmHandler, rotationHandler, logger: createMemoryLogger() });
    const res = await dispatcher.handle({ type: 'ATM' });
    assert.equal(res.handled, true);
    assert.equal(res.result.status, 'denied');
    assert.equal(res.result.reason, 'TOKEN_SPENT');
  });
});
