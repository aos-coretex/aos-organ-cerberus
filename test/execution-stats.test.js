import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExecutionStats } from '../lib/execution-stats.js';

describe('Execution Stats', () => {
  it('1. initial snapshot is all zeros, rate = 0', () => {
    const s = createExecutionStats();
    const snap = s.snapshot();
    assert.equal(snap.total_attempted, 0);
    assert.equal(snap.total_executed, 0);
    assert.equal(snap.total_rolled_forward, 0);
    assert.equal(snap.total_denied, 0);
    assert.equal(snap.denial_rate, 0);
    assert.equal(snap.last_execution_at, null);
  });

  it('2. attempt + execution: total_attempted=1, total_executed=1, denial_rate=0', () => {
    const s = createExecutionStats();
    s.recordAttempt();
    s.recordExecuted();
    const snap = s.snapshot();
    assert.equal(snap.total_attempted, 1);
    assert.equal(snap.total_executed, 1);
    assert.equal(snap.total_denied, 0);
    assert.equal(snap.denial_rate, 0);
    assert.ok(snap.last_execution_at);
  });

  it('3. attempt + rollforward: total_rolled_forward=1, total_denied=0', () => {
    const s = createExecutionStats();
    s.recordAttempt();
    s.recordRolledForward();
    const snap = s.snapshot();
    assert.equal(snap.total_attempted, 1);
    assert.equal(snap.total_rolled_forward, 1);
    assert.equal(snap.total_executed, 0);
    assert.equal(snap.total_denied, 0);
  });

  it('4. attempt with no execute/rollforward: total_denied=1', () => {
    const s = createExecutionStats();
    s.recordAttempt();
    // denial path — no recordExecuted, no recordRolledForward
    const snap = s.snapshot();
    assert.equal(snap.total_attempted, 1);
    assert.equal(snap.total_denied, 1);
    assert.equal(snap.denial_rate, 1);
  });

  it('5. denial_rate computed correctly across mixed outcomes (10/6/1/3 → 0.3)', () => {
    const s = createExecutionStats();
    for (let i = 0; i < 10; i++) s.recordAttempt();
    for (let i = 0; i < 6; i++) s.recordExecuted();
    s.recordRolledForward();
    // 10 - 6 - 1 = 3 denied
    const snap = s.snapshot();
    assert.equal(snap.total_attempted, 10);
    assert.equal(snap.total_executed, 6);
    assert.equal(snap.total_rolled_forward, 1);
    assert.equal(snap.total_denied, 3);
    assert.equal(snap.denial_rate, 0.3);
  });
});
