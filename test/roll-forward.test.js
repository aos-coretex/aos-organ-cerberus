import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { composeRollForwardOtm, composeExecutionCompletedOtm } from '../lib/roll-forward.js';

const PARAMS = {
  originalTokenUrn: 'urn:graphheight:authorization_token:orig-1',
  apRef:            'urn:llm-ops:apm:ap-1',
  rulingRef:        'urn:llm-ops:ruling:ruling-1',
  executionId:      'urn:llm-ops:execution:exec-1',
  reason:           'WRITE_TARGET_ERROR',
  detail:           { status: 500, body: 'internal error' },
};

describe('Roll-Forward OTM Composers', () => {
  it('1. composeRollForwardOtm type is OTM', () => {
    const otm = composeRollForwardOtm(PARAMS);
    assert.equal(otm.type, 'OTM');
  });

  it('2. source_organ is Cerberus, target_organ is Nomos', () => {
    const otm = composeRollForwardOtm(PARAMS);
    assert.equal(otm.source_organ, 'Cerberus');
    assert.equal(otm.target_organ, 'Nomos');
  });

  it('3. payload.event_type is token_execution_failed', () => {
    const otm = composeRollForwardOtm(PARAMS);
    assert.equal(otm.payload.event_type, 'token_execution_failed');
  });

  it('4. payload contains original_token_urn, ap_ref, ruling_ref, execution_id, failure_reason, failure_detail', () => {
    const otm = composeRollForwardOtm(PARAMS);
    assert.equal(otm.payload.original_token_urn, PARAMS.originalTokenUrn);
    assert.equal(otm.payload.ap_ref, PARAMS.apRef);
    assert.equal(otm.payload.ruling_ref, PARAMS.rulingRef);
    assert.equal(otm.payload.execution_id, PARAMS.executionId);
    assert.equal(otm.payload.failure_reason, PARAMS.reason);
    assert.deepEqual(otm.payload.failure_detail, PARAMS.detail);
  });

  it('5. composeExecutionCompletedOtm target_organ is * (broadcast)', () => {
    const otm = composeExecutionCompletedOtm({
      executionId: 'urn:llm-ops:execution:e1',
      tokenUrn:    'urn:graphheight:authorization_token:t1',
      apRef:       'urn:llm-ops:apm:a1',
      result:      { urn: 'urn:llm-ops:test:c1', status: 'created' },
    });
    assert.equal(otm.type, 'OTM');
    assert.equal(otm.source_organ, 'Cerberus');
    assert.equal(otm.target_organ, '*');
  });

  it('6. composeExecutionCompletedOtm payload.event_type is execution_completed, status is executed', () => {
    const otm = composeExecutionCompletedOtm({
      executionId: 'urn:llm-ops:execution:e1',
      tokenUrn:    'urn:graphheight:authorization_token:t1',
      apRef:       'urn:llm-ops:apm:a1',
      result:      { urn: 'urn:llm-ops:test:c1', status: 'created' },
    });
    assert.equal(otm.payload.event_type, 'execution_completed');
    assert.equal(otm.payload.status, 'executed');
    assert.equal(otm.payload.execution_id, 'urn:llm-ops:execution:e1');
    assert.equal(otm.payload.token_urn, 'urn:graphheight:authorization_token:t1');
    assert.deepEqual(otm.payload.result, { urn: 'urn:llm-ops:test:c1', status: 'created' });
  });

  it('7. message_id is a well-formed URN in the otm namespace', () => {
    const otm = composeRollForwardOtm(PARAMS);
    assert.match(otm.message_id, /^urn:llm-ops:otm:/);
  });

  it('8. timestamp is ISO 8601', () => {
    const otm = composeRollForwardOtm(PARAMS);
    assert.match(otm.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });
});
