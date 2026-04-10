import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRotationHandler } from '../handlers/credential-rotation.js';
import { createMemoryLogger } from '../lib/logger.js';

function makeFakeStore() {
  const calls = [];
  return {
    calls,
    rotate(name) {
      calls.push(name);
      if (name === 'will-fail') return { rotated: false, reason: 'keychain_miss' };
      if (name === 'unknown') return { rotated: false, reason: 'unknown_name' };
      return { rotated: true, generation: 42 };
    },
    status() {
      // Minimal status stub — empty credential list so oldGeneration is null.
      return { total: 0, loaded: 0, missing: 0, credentials: [] };
    },
  };
}

describe('Rotation Handler — pure dispatcher', () => {
  it('1. calls credentialStore.rotate(name) with the notification credential_name', async () => {
    const credentialStore = makeFakeStore();
    const logger = createMemoryLogger();
    const handle = createRotationHandler({ credentialStore, logger });
    const result = await handle({ credential_name: 'graphheight-write' });
    assert.deepEqual(credentialStore.calls, ['graphheight-write']);
    assert.deepEqual(result, { rotated: true, generation: 42 });
  });

  it('2. missing credential_name returns {rotated:false, reason:missing_name}', async () => {
    const credentialStore = makeFakeStore();
    const logger = createMemoryLogger();
    const handle = createRotationHandler({ credentialStore, logger });
    const result = await handle({});
    assert.deepEqual(result, { rotated: false, reason: 'missing_name' });
    assert.equal(credentialStore.calls.length, 0);
    assert.ok(logger.entries.find((e) => e.event === 'rotation_notification_missing_name'));
  });

  it('3. successful rotation logs rotation_handled with result', async () => {
    const credentialStore = makeFakeStore();
    const logger = createMemoryLogger();
    const handle = createRotationHandler({ credentialStore, logger });
    await handle({ credential_name: 'radiant-write' });
    const entry = logger.entries.find((e) => e.event === 'rotation_handled');
    assert.ok(entry);
    assert.equal(entry.name, 'radiant-write');
    assert.deepEqual(entry.result, { rotated: true, generation: 42 });
  });

  it('4. failed rotation still returns cleanly (no throw, structured result)', async () => {
    const credentialStore = makeFakeStore();
    const logger = createMemoryLogger();
    const handle = createRotationHandler({ credentialStore, logger });
    const result = await handle({ credential_name: 'will-fail' });
    assert.deepEqual(result, { rotated: false, reason: 'keychain_miss' });
    const entry = logger.entries.find((e) => e.event === 'rotation_handled');
    assert.ok(entry);
    assert.deepEqual(entry.result, { rotated: false, reason: 'keychain_miss' });
  });

  it('5. null/undefined notification does not reject', async () => {
    const credentialStore = makeFakeStore();
    const logger = createMemoryLogger();
    const handle = createRotationHandler({ credentialStore, logger });
    await assert.doesNotReject(() => handle(null));
    await assert.doesNotReject(() => handle(undefined));
  });
});
