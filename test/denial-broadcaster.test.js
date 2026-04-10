import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDenialBroadcaster } from '../lib/denial-broadcaster.js';
import { DENIAL_SEVERITY } from '../lib/denial-reasons.js';
import { createMemoryLogger } from '../lib/logger.js';

function makeSpine({ throws = false } = {}) {
  const broadcasts = [];
  return {
    broadcasts,
    broadcast: async (msg) => {
      if (throws) throw new Error('spine down');
      broadcasts.push(msg);
    },
  };
}

describe('Denial Broadcaster', () => {
  it('1. broadcast emits OTM with Cerberus source, * target, execution_denied event_type', async () => {
    const spine = makeSpine();
    const logger = createMemoryLogger();
    const b = createDenialBroadcaster({ spine, logger });
    await b.broadcast({
      executionId: 'urn:llm-ops:execution:e1',
      tokenUrn: 'urn:graphheight:authorization_token:t1',
      reason: 'TOKEN_SPENT',
      detail: { source: 'blockchain' },
    });
    assert.equal(spine.broadcasts.length, 1);
    const otm = spine.broadcasts[0];
    assert.equal(otm.type, 'OTM');
    assert.equal(otm.source_organ, 'Cerberus');
    assert.equal(otm.target_organ, '*');
    assert.equal(otm.payload.event_type, 'execution_denied');
    assert.equal(otm.payload.execution_id, 'urn:llm-ops:execution:e1');
    assert.equal(otm.payload.token_urn, 'urn:graphheight:authorization_token:t1');
    assert.ok(otm.timestamp);
  });

  it('2. payload contains reason, severity (from DENIAL_SEVERITY), detail', async () => {
    const spine = makeSpine();
    const logger = createMemoryLogger();
    const b = createDenialBroadcaster({ spine, logger });
    await b.broadcast({
      executionId: 'urn:llm-ops:execution:e2',
      tokenUrn: 'urn:graphheight:authorization_token:t2',
      reason: 'CREDENTIAL_UNAVAILABLE',
      detail: { credential_name: 'graphheight-write' },
    });
    const otm = spine.broadcasts[0];
    assert.equal(otm.payload.reason, 'CREDENTIAL_UNAVAILABLE');
    assert.equal(otm.payload.severity, DENIAL_SEVERITY.CREDENTIAL_UNAVAILABLE);
    assert.equal(otm.payload.severity, 'critical');
    assert.deepEqual(otm.payload.detail, { credential_name: 'graphheight-write' });
  });

  it('3. broadcaster swallows spine.broadcast errors (logs denial_broadcast_failed, does not throw)', async () => {
    const spine = makeSpine({ throws: true });
    const logger = createMemoryLogger();
    const b = createDenialBroadcaster({ spine, logger });
    await assert.doesNotReject(
      b.broadcast({
        executionId: 'urn:llm-ops:execution:e3',
        tokenUrn: 'urn:graphheight:authorization_token:t3',
        reason: 'TOKEN_SPENT',
        detail: null,
      }),
    );
    const failedEntry = logger.entries.find((e) => e.event === 'denial_broadcast_failed');
    assert.ok(failedEntry, 'denial_broadcast_failed not logged');
    assert.equal(failedEntry.reason, 'TOKEN_SPENT');
    assert.equal(failedEntry.error, 'spine down');
  });

  it('4. unknown reason still broadcasts (assertKnownReason happens upstream)', async () => {
    const spine = makeSpine();
    const logger = createMemoryLogger();
    const b = createDenialBroadcaster({ spine, logger });
    await b.broadcast({
      executionId: 'urn:llm-ops:execution:e4',
      tokenUrn: 'urn:graphheight:authorization_token:t4',
      reason: 'TOTALLY_UNKNOWN',
      detail: null,
    });
    assert.equal(spine.broadcasts.length, 1);
    const otm = spine.broadcasts[0];
    assert.equal(otm.payload.reason, 'TOTALLY_UNKNOWN');
    assert.equal(otm.payload.severity, 'error', 'unknown reason defaults to error severity');
  });

  it('5. message_id is a valid URN (urn:llm-ops:otm:*)', async () => {
    const spine = makeSpine();
    const logger = createMemoryLogger();
    const b = createDenialBroadcaster({ spine, logger });
    await b.broadcast({
      executionId: 'urn:llm-ops:execution:e5',
      tokenUrn: 'urn:graphheight:authorization_token:t5',
      reason: 'TOKEN_EXPIRED',
      detail: null,
    });
    const otm = spine.broadcasts[0];
    assert.match(otm.message_id, /^urn:llm-ops:otm:/);
  });
});
