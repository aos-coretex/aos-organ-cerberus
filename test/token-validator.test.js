import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTokenValidator, DENIAL } from '../lib/token-validator.js';

const CONFIG = {
  graphUrl: 'http://127.0.0.1:4020',
  requiredAtmSourceOrgan: 'Thalamus',
};

const TOKEN_URN = 'urn:graphheight:authorization_token:test-abc';

function freshTokenConcept(overrides = {}) {
  return {
    scope: {
      targets: ['urn:t:a'],
      action_types: ['write'],
      ttl_seconds: 3600,
      conditions: ['precheck_ok'],
    },
    issued_by: 'Nomos',
    issued_at: new Date().toISOString(),
    ap_reference: 'urn:llm-ops:apm:test',
    ruling_reference: 'urn:llm-ops:ruling:test',
    urn_format_version: 'interim',
    status: 'issued',
    ...overrides,
  };
}

function validAtm() {
  return {
    type: 'ATM',
    source_organ: 'Thalamus',
    target_organ: 'Cerberus',
    message_id: 'urn:llm-ops:atm:test',
    timestamp: new Date().toISOString(),
    payload: { token_urn: TOKEN_URN },
  };
}

function validRequest() {
  return {
    targets: ['urn:t:a'],
    action_type: 'write',
    conditionState: { precheck_ok: true },
  };
}

function makeDeps({
  tokenConcept = freshTokenConcept(),
  spent = { spent: false, source: 'blockchain' },
  signature = { valid: true, reason: null },
  getTokenConceptImpl,
  checkSpentImpl,
  verifySignatureImpl,
} = {}) {
  const spies = {
    getTokenConcept: 0,
    checkSpent: 0,
    verifySignature: 0,
  };
  return {
    spies,
    deps: {
      getTokenConcept: getTokenConceptImpl ?? (async () => {
        spies.getTokenConcept++;
        return tokenConcept;
      }),
      checkSpent: checkSpentImpl ?? (async () => {
        spies.checkSpent++;
        return spent;
      }),
      verifySignature: verifySignatureImpl ?? (() => {
        spies.verifySignature++;
        return signature;
      }),
    },
  };
}

describe('Token Validator — 6-step pipeline', () => {
  // 1
  it('1. source_organ invalid → DENY (SOURCE_ORGAN_INVALID)', async () => {
    const { deps } = makeDeps();
    const validator = createTokenValidator({ config: CONFIG, deps });
    const atm = { ...validAtm(), source_organ: 'Cortex' };
    const result = await validator.validate({ atm, request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.SOURCE_ORGAN_INVALID);
    assert.equal(result.detail.observed, 'Cortex');
  });

  // 2
  it('2. missing token_urn → DENY (TOKEN_MISSING)', async () => {
    const { deps } = makeDeps();
    const validator = createTokenValidator({ config: CONFIG, deps });
    const atm = { ...validAtm(), payload: {} };
    const result = await validator.validate({ atm, request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_MISSING);
  });

  // 3
  it('3. token not found in Graph → DENY (TOKEN_NOT_FOUND)', async () => {
    const { deps } = makeDeps({ getTokenConceptImpl: async () => null });
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_NOT_FOUND);
    assert.equal(result.detail.token_urn, TOKEN_URN);
  });

  // 4
  it('4. getTokenConcept throws → DENY (GRAPHHEIGHT_UNREACHABLE, step:getTokenConcept)', async () => {
    const { deps } = makeDeps({ getTokenConceptImpl: async () => { throw new Error('boom'); } });
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.GRAPHHEIGHT_UNREACHABLE);
    assert.equal(result.detail.step, 'getTokenConcept');
  });

  // 5
  it('5. token SPENT (blockchain) → DENY (TOKEN_SPENT)', async () => {
    const { deps } = makeDeps({ spent: { spent: true, source: 'blockchain' } });
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_SPENT);
    assert.equal(result.detail.source, 'blockchain');
  });

  // 6
  it('6. token SPENT (concept-fallback) → DENY (TOKEN_SPENT, source:concept-fallback)', async () => {
    const { deps } = makeDeps({ spent: { spent: true, source: 'concept-fallback' } });
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_SPENT);
    assert.equal(result.detail.source, 'concept-fallback');
  });

  // 7
  it('7. checkSpent throws → DENY (GRAPHHEIGHT_UNREACHABLE, step:checkSpent)', async () => {
    const { deps } = makeDeps({ checkSpentImpl: async () => { throw new Error('netdown'); } });
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.GRAPHHEIGHT_UNREACHABLE);
    assert.equal(result.detail.step, 'checkSpent');
  });

  // 8
  it('8. signature invalid (mocked) → DENY (TOKEN_SIGNATURE_INVALID)', async () => {
    const { deps } = makeDeps({ verifySignatureImpl: () => ({ valid: false, reason: 'bad_sig' }) });
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_SIGNATURE_INVALID);
    assert.equal(result.detail.reason, 'bad_sig');
  });

  // 9
  it('9. TTL expired → DENY (TOKEN_EXPIRED)', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    const { deps } = makeDeps({
      tokenConcept: freshTokenConcept({
        issued_at: twoHoursAgo,
        scope: { targets: ['urn:t:a'], action_types: ['write'], ttl_seconds: 3600, conditions: [] },
      }),
    });
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_EXPIRED);
    assert.equal(result.detail.ttl_seconds, 3600);
  });

  // 10
  it('10. TTL malformed (ttl_seconds missing) → DENY (TOKEN_EXPIRED, reason:malformed_ttl)', async () => {
    const { deps } = makeDeps({
      tokenConcept: freshTokenConcept({
        scope: { targets: ['urn:t:a'], action_types: ['write'], conditions: [] },
      }),
    });
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_EXPIRED);
    assert.equal(result.detail.reason, 'malformed_ttl');
  });

  // 11
  it('11. scope mismatch — unknown target → DENY (TOKEN_SCOPE_MISMATCH_TARGETS)', async () => {
    const { deps } = makeDeps();
    const validator = createTokenValidator({ config: CONFIG, deps });
    const request = { ...validRequest(), targets: ['urn:t:a', 'urn:t:rogue'] };
    const result = await validator.validate({ atm: validAtm(), request });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_SCOPE_MISMATCH_TARGETS);
    assert.deepEqual(result.detail.unscoped, ['urn:t:rogue']);
  });

  // 12
  it('12. scope mismatch — wrong action → DENY (TOKEN_SCOPE_MISMATCH_ACTIONS)', async () => {
    const { deps } = makeDeps();
    const validator = createTokenValidator({ config: CONFIG, deps });
    const request = { ...validRequest(), action_type: 'delete' };
    const result = await validator.validate({ atm: validAtm(), request });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_SCOPE_MISMATCH_ACTIONS);
    assert.equal(result.detail.requested, 'delete');
    assert.deepEqual(result.detail.allowed, ['write']);
  });

  // 13
  it('13. scope mismatch — missing action → DENY (TOKEN_SCOPE_MISMATCH_ACTIONS)', async () => {
    const { deps } = makeDeps();
    const validator = createTokenValidator({ config: CONFIG, deps });
    const request = { ...validRequest(), action_type: undefined };
    const result = await validator.validate({ atm: validAtm(), request });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.TOKEN_SCOPE_MISMATCH_ACTIONS);
    assert.equal(result.detail.requested, null);
  });

  // 14
  it('14. conditions unmet → DENY (CONDITIONS_NOT_MET)', async () => {
    const { deps } = makeDeps();
    const validator = createTokenValidator({ config: CONFIG, deps });
    const request = { ...validRequest(), conditionState: {} };
    const result = await validator.validate({ atm: validAtm(), request });
    assert.equal(result.valid, false);
    assert.equal(result.reason, DENIAL.CONDITIONS_NOT_MET);
    assert.deepEqual(result.detail.unmet, ['precheck_ok']);
  });

  // 15
  it('15. conditions satisfied → PASS', async () => {
    const { deps } = makeDeps();
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, true);
  });

  // 16
  it('16. valid token — happy path — all 6 checks green', async () => {
    const tokenConcept = freshTokenConcept();
    const { deps } = makeDeps({ tokenConcept });
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, true);
    assert.deepEqual(result.token, tokenConcept);
  });

  // 17
  it('17. short-circuit — SPENT skips signature / TTL / scope / conditions', async () => {
    const { deps, spies } = makeDeps({
      spent: { spent: true, source: 'blockchain' },
    });
    const validator = createTokenValidator({ config: CONFIG, deps });
    await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(spies.getTokenConcept, 1, 'getTokenConcept called once');
    assert.equal(spies.checkSpent, 1, 'checkSpent called once');
    assert.equal(spies.verifySignature, 0, 'verifySignature NOT called after SPENT');
  });

  // 18
  it('18. no side effects — validate does not acquire markSpent or any write path', async () => {
    // The validator is pure — it reads tokens and checks state, never writes.
    // SPENT marking is the execution engine's job (relay c0m-3), not the
    // validator's. The injected deps expose only the read path
    // (getTokenConcept, checkSpent, verifySignature).
    const { deps } = makeDeps();
    const validator = createTokenValidator({ config: CONFIG, deps });
    const result = await validator.validate({ atm: validAtm(), request: validRequest() });
    assert.equal(result.valid, true);

    // Defense in depth: markSpent must not appear in the validator's deps.
    assert.equal(deps.markSpent, undefined);
  });
});
