/**
 * Rotation Handler — audit wiring tests.
 *
 * Successful rotations produce a credential_rotated audit record. Failed
 * rotations do not. Audit calls never contain credential values.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRotationHandler } from '../handlers/credential-rotation.js';
import { createMemoryLogger } from '../lib/logger.js';

const SECRET = 'SECRET-FIXTURE-VALUE-67890';

function makeStore({ currentGen = 1, nextGen = 2, willFail = false } = {}) {
  const calls = [];
  return {
    calls,
    status() {
      return {
        total: 1,
        loaded: 1,
        missing: 0,
        credentials: [{ name: 'graphheight-write', current_generation: currentGen }],
      };
    },
    rotate(name) {
      calls.push(name);
      if (willFail) return { rotated: false, reason: 'keychain_miss' };
      return { rotated: true, generation: nextGen };
    },
  };
}

function makeAuditSpy() {
  const calls = [];
  return {
    calls,
    recordCredentialRotated: async (data) => {
      calls.push(data);
      return { ok: true, urn: 'urn:llm-ops:cerberus_audit:fixture' };
    },
  };
}

describe('Rotation Handler — audit wiring', () => {
  it('1. successful rotation calls auditWriter.recordCredentialRotated with old/new generation', async () => {
    const credentialStore = makeStore({ currentGen: 1, nextGen: 2 });
    const auditWriter = makeAuditSpy();
    const logger = createMemoryLogger();
    const handle = createRotationHandler({ credentialStore, logger, auditWriter });
    const result = await handle({ credential_name: 'graphheight-write' });
    assert.equal(result.rotated, true);
    assert.equal(auditWriter.calls.length, 1);
    assert.equal(auditWriter.calls[0].credential_name, 'graphheight-write');
    assert.equal(auditWriter.calls[0].old_generation, 1);
    assert.equal(auditWriter.calls[0].new_generation, 2);
  });

  it('2. failed rotation does NOT call the audit writer', async () => {
    const credentialStore = makeStore({ willFail: true });
    const auditWriter = makeAuditSpy();
    const logger = createMemoryLogger();
    const handle = createRotationHandler({ credentialStore, logger, auditWriter });
    const result = await handle({ credential_name: 'graphheight-write' });
    assert.equal(result.rotated, false);
    assert.equal(auditWriter.calls.length, 0);
  });

  it('3. audit call args never contain credential values (grep for fixture SECRET)', async () => {
    const credentialStore = makeStore();
    const auditWriter = makeAuditSpy();
    const logger = createMemoryLogger();
    const handle = createRotationHandler({ credentialStore, logger, auditWriter });
    await handle({ credential_name: 'graphheight-write' });
    const serialized = JSON.stringify(auditWriter.calls);
    assert.equal(serialized.includes(SECRET), false);
    assert.equal(serialized.includes('"value"'), false);
  });
});
