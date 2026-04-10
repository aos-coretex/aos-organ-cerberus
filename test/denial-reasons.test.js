import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DENIAL,
  DENIAL_SEVERITY,
  DENIAL_CATEGORY,
  assertKnownReason,
} from '../lib/denial-reasons.js';

describe('Denial Reasons Taxonomy', () => {
  it('1. DENIAL is frozen — adding a property throws in strict mode', () => {
    assert.equal(Object.isFrozen(DENIAL), true);
    assert.throws(
      () => {
        DENIAL.NEW_REASON = 'NEW_REASON';
      },
      TypeError,
    );
  });

  it('2. DENIAL_SEVERITY contains a severity for every DENIAL key', () => {
    for (const key of Object.keys(DENIAL)) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(DENIAL_SEVERITY, key),
        `missing severity for ${key}`,
      );
      const sev = DENIAL_SEVERITY[key];
      assert.ok(sev === 'error' || sev === 'critical', `invalid severity ${sev} for ${key}`);
    }
  });

  it('3. DENIAL_CATEGORY contains a category for every DENIAL key', () => {
    const allowed = new Set(['precondition', 'validation', 'execution', 'infrastructure']);
    for (const key of Object.keys(DENIAL)) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(DENIAL_CATEGORY, key),
        `missing category for ${key}`,
      );
      assert.ok(
        allowed.has(DENIAL_CATEGORY[key]),
        `invalid category ${DENIAL_CATEGORY[key]} for ${key}`,
      );
    }
  });

  it('4. assertKnownReason returns the reason when known', () => {
    assert.equal(assertKnownReason('TOKEN_SPENT'), 'TOKEN_SPENT');
    assert.equal(assertKnownReason(DENIAL.GRAPHHEIGHT_UNREACHABLE), 'GRAPHHEIGHT_UNREACHABLE');
  });

  it('5. assertKnownReason throws on an ad-hoc string', () => {
    assert.throws(() => assertKnownReason('MADE_UP_REASON'), /Unknown denial reason/);
    assert.throws(() => assertKnownReason(''), /Unknown denial reason/);
    assert.throws(() => assertKnownReason(undefined), /Unknown denial reason/);
  });

  it('6. No orphan entries — SEVERITY and CATEGORY key sets match DENIAL exactly', () => {
    const denialKeys = new Set(Object.keys(DENIAL));
    const severityKeys = new Set(Object.keys(DENIAL_SEVERITY));
    const categoryKeys = new Set(Object.keys(DENIAL_CATEGORY));

    assert.equal(denialKeys.size, severityKeys.size, 'severity has orphan keys');
    assert.equal(denialKeys.size, categoryKeys.size, 'category has orphan keys');

    for (const k of denialKeys) {
      assert.ok(severityKeys.has(k), `severity missing ${k}`);
      assert.ok(categoryKeys.has(k), `category missing ${k}`);
    }
    for (const k of severityKeys) {
      assert.ok(denialKeys.has(k), `severity has extra key ${k}`);
    }
    for (const k of categoryKeys) {
      assert.ok(denialKeys.has(k), `category has extra key ${k}`);
    }
  });
});
