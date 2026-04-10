import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createKeychainReader, createCredentialStore } from '../lib/credential-store.js';
import { createMemoryLogger } from '../lib/logger.js';

const onMac = process.platform === 'darwin';

describe('Credential Store — Keychain shell-out', { skip: !onMac }, () => {
  it('1. load() reports missing for a service that has no Keychain entries (no throw)', () => {
    // Use a service name that is extremely unlikely to exist in the local Keychain.
    const keychainService = `com.coretex.cerberus.test-missing-${Date.now()}`;
    const logger = createMemoryLogger();
    const store = createCredentialStore({
      keychainService,
      registeredNames: ['definitely-not-in-keychain-zzz-0xdeadbeef'],
      logger,
    });
    assert.doesNotThrow(() => store.load());
    const s = store.status();
    assert.equal(s.loaded, 0);
    assert.equal(s.missing, 1);
    const missing = logger.entries.find((e) => e.event === 'credential_missing');
    assert.ok(missing);
  });

  it('2. createKeychainReader uses execFileSync with array argv (no shell string)', () => {
    const capturedArgv = [];
    let capturedOpts = null;
    const mockExec = (file, args, opts) => {
      capturedArgv.push([file, ...args]);
      capturedOpts = opts;
      // Return a fake value; the test only inspects argv shape.
      return 'fake-value\n';
    };
    const reader = createKeychainReader({
      keychainService: 'com.coretex.cerberus.test',
      execFileSync: mockExec,
    });
    const value = reader('some-cred-name');

    assert.equal(value, 'fake-value');
    assert.equal(capturedArgv.length, 1);
    assert.deepEqual(capturedArgv[0], [
      'security',
      'find-generic-password',
      '-s', 'com.coretex.cerberus.test',
      '-a', 'some-cred-name',
      '-w',
    ]);
    // Shape of opts — stdin ignored, stderr captured
    assert.equal(capturedOpts.encoding, 'utf8');
    assert.deepEqual(capturedOpts.stdio, ['ignore', 'pipe', 'pipe']);
  });
});
