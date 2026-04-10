import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { verifySignature } from '../lib/signature-verifier.js';

describe('Signature Verifier — interim stub', () => {
  it('1. returns { valid:true, reason:null } for any token concept', () => {
    const tokenConcept = {
      scope: { targets: ['urn:t:a'], action_types: ['write'], ttl_seconds: 3600, conditions: [] },
      issued_at: new Date().toISOString(),
      urn_format_version: 'interim',
    };
    assert.deepEqual(verifySignature(tokenConcept), { valid: true, reason: null });
  });

  it('2. is pure — no I/O, no network (no await, synchronous return)', () => {
    const result = verifySignature({});
    // Must be the literal object, not a Promise
    assert.equal(typeof result, 'object');
    assert.equal(typeof result.then, 'undefined');
    assert.equal(result.valid, true);
  });

  it('3. does not crash on undefined input (interim stub contract)', () => {
    assert.doesNotThrow(() => verifySignature(undefined));
    assert.deepEqual(verifySignature(undefined), { valid: true, reason: null });
  });
});
