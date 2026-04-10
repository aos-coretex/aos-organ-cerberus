import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDenialCounter } from '../lib/denial-counter.js';

describe('Denial Counter', () => {
  it('1. record increments total', () => {
    const c = createDenialCounter();
    c.record('TOKEN_SPENT');
    c.record('TOKEN_EXPIRED');
    c.record('TOKEN_SPENT');
    assert.equal(c.snapshot().total_denials, 3);
  });

  it('2. record increments by_reason for the specific reason', () => {
    const c = createDenialCounter();
    c.record('TOKEN_SPENT');
    c.record('TOKEN_SPENT');
    c.record('TOKEN_EXPIRED');
    const snap = c.snapshot();
    assert.equal(snap.by_reason.TOKEN_SPENT, 2);
    assert.equal(snap.by_reason.TOKEN_EXPIRED, 1);
  });

  it('3. record increments by_category for the reason\'s category', () => {
    const c = createDenialCounter();
    c.record('TOKEN_SPENT');                  // validation
    c.record('TOKEN_EXPIRED');                // validation
    c.record('CREDENTIAL_UNAVAILABLE');       // execution
    c.record('GRAPHHEIGHT_UNREACHABLE');      // infrastructure
    c.record('SOURCE_ORGAN_INVALID');         // precondition
    const snap = c.snapshot();
    assert.equal(snap.by_category.validation, 2);
    assert.equal(snap.by_category.execution, 1);
    assert.equal(snap.by_category.infrastructure, 1);
    assert.equal(snap.by_category.precondition, 1);
  });

  it('4. snapshot returns a plain object serializable via JSON.stringify', () => {
    const c = createDenialCounter();
    c.record('TOKEN_SPENT');
    const snap = c.snapshot();
    const roundTrip = JSON.parse(JSON.stringify(snap));
    assert.deepEqual(roundTrip, snap);
    assert.equal(typeof snap.by_reason, 'object');
    assert.equal(typeof snap.by_category, 'object');
  });

  it('5. first_denial_at set on first record; last_denial_at updated on each', async () => {
    const c = createDenialCounter();
    assert.equal(c.snapshot().first_denial_at, null);
    assert.equal(c.snapshot().last_denial_at, null);

    c.record('TOKEN_SPENT');
    const snap1 = c.snapshot();
    assert.ok(snap1.first_denial_at);
    assert.equal(snap1.first_denial_at, snap1.last_denial_at);

    // Force a different ISO string by waiting a millisecond.
    await new Promise((resolve) => setTimeout(resolve, 2));
    c.record('TOKEN_EXPIRED');
    const snap2 = c.snapshot();
    assert.equal(snap2.first_denial_at, snap1.first_denial_at, 'first should not change');
    assert.notEqual(snap2.last_denial_at, snap1.last_denial_at, 'last should advance');
  });

  it('6. reset clears all counts and timestamps', () => {
    const c = createDenialCounter();
    c.record('TOKEN_SPENT');
    c.record('TOKEN_EXPIRED');
    c.reset();
    const snap = c.snapshot();
    assert.equal(snap.total_denials, 0);
    assert.deepEqual(snap.by_reason, {});
    assert.deepEqual(snap.by_category, {});
    assert.equal(snap.first_denial_at, null);
    assert.equal(snap.last_denial_at, null);
  });
});
