/**
 * Audit Writer tests — spins up a local HTTP server to stand in for the Graph
 * organ and asserts every audit request's shape, headers, and body.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAuditWriter } from '../lib/audit-writer.js';
import { createMemoryLogger } from '../lib/logger.js';

function startGraphMock(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const parsed = body ? JSON.parse(body) : null;
        const { status = 200, response = {} } = handler(req, parsed) ?? {};
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(response));
      });
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function makeRecorder() {
  const calls = [];
  return {
    calls,
    handler(req, body) {
      calls.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        body,
      });
      return { status: 200, response: { ok: true } };
    },
  };
}

describe('Audit Writer', () => {
  it('1. recordAttempt POSTs to /concepts with type: cerberus_audit', async () => {
    const rec = makeRecorder();
    const { srv, url } = await startGraphMock(rec.handler);
    try {
      const writer = createAuditWriter({ config: { graphUrl: url }, logger: createMemoryLogger() });
      const result = await writer.recordAttempt({
        execution_id: 'urn:llm-ops:execution:a1',
        token_urn: 'urn:graphheight:authorization_token:t1',
        action_type: 'graph_concept_upsert',
        targets: ['urn:t:a'],
        credential_name: 'graphheight-write',
      });
      assert.equal(result.ok, true);
      assert.equal(rec.calls.length, 1);
      assert.equal(rec.calls[0].method, 'POST');
      assert.equal(rec.calls[0].url, '/concepts');
      assert.equal(rec.calls[0].body.type, 'cerberus_audit');
    } finally {
      srv.close();
    }
  });

  it('2. audit URN has prefix urn:llm-ops:cerberus_audit:', async () => {
    const rec = makeRecorder();
    const { srv, url } = await startGraphMock(rec.handler);
    try {
      const writer = createAuditWriter({ config: { graphUrl: url }, logger: createMemoryLogger() });
      const result = await writer.recordAttempt({ execution_id: 'e', token_urn: 't' });
      assert.match(result.urn, /^urn:llm-ops:cerberus_audit:/);
      assert.equal(rec.calls[0].body.urn, result.urn);
    } finally {
      srv.close();
    }
  });

  it('3. X-Infrastructure-Exemption: cerberus-audit-trail header is set', async () => {
    const rec = makeRecorder();
    const { srv, url } = await startGraphMock(rec.handler);
    try {
      const writer = createAuditWriter({ config: { graphUrl: url }, logger: createMemoryLogger() });
      await writer.recordAttempt({ execution_id: 'e', token_urn: 't' });
      assert.equal(rec.calls[0].headers['x-infrastructure-exemption'], 'cerberus-audit-trail');
    } finally {
      srv.close();
    }
  });

  it('4. X-Organ-Name: Cerberus header is set', async () => {
    const rec = makeRecorder();
    const { srv, url } = await startGraphMock(rec.handler);
    try {
      const writer = createAuditWriter({ config: { graphUrl: url }, logger: createMemoryLogger() });
      await writer.recordAttempt({ execution_id: 'e', token_urn: 't' });
      assert.equal(rec.calls[0].headers['x-organ-name'], 'Cerberus');
    } finally {
      srv.close();
    }
  });

  it('5. recordDenied sets event_type:execution_denied and denied_at', async () => {
    const rec = makeRecorder();
    const { srv, url } = await startGraphMock(rec.handler);
    try {
      const writer = createAuditWriter({ config: { graphUrl: url }, logger: createMemoryLogger() });
      await writer.recordDenied({
        execution_id: 'e',
        token_urn: 't',
        reason: 'TOKEN_SPENT',
        severity: 'error',
        detail: {},
      });
      const data = rec.calls[0].body.data;
      assert.equal(data.event_type, 'execution_denied');
      assert.ok(data.denied_at);
      assert.match(data.denied_at, /^\d{4}-\d{2}-\d{2}T/);
    } finally {
      srv.close();
    }
  });

  it('6. recordCommitted sets event_type:execution_committed and committed_at', async () => {
    const rec = makeRecorder();
    const { srv, url } = await startGraphMock(rec.handler);
    try {
      const writer = createAuditWriter({ config: { graphUrl: url }, logger: createMemoryLogger() });
      await writer.recordCommitted({
        execution_id: 'e',
        token_urn: 't',
        spent_via: 'blockchain',
      });
      const data = rec.calls[0].body.data;
      assert.equal(data.event_type, 'execution_committed');
      assert.equal(data.spent_via, 'blockchain');
      assert.ok(data.committed_at);
    } finally {
      srv.close();
    }
  });

  it('7. recordCompleted sets event_type:execution_completed and completed_at', async () => {
    const rec = makeRecorder();
    const { srv, url } = await startGraphMock(rec.handler);
    try {
      const writer = createAuditWriter({ config: { graphUrl: url }, logger: createMemoryLogger() });
      await writer.recordCompleted({
        execution_id: 'e',
        token_urn: 't',
        action_type: 'graph_concept_upsert',
        result: { urn: 'urn:llm-ops:x:y', status: 'created' },
      });
      const data = rec.calls[0].body.data;
      assert.equal(data.event_type, 'execution_completed');
      assert.equal(data.action_type, 'graph_concept_upsert');
      assert.ok(data.completed_at);
    } finally {
      srv.close();
    }
  });

  it('8. recordRolledForward sets event_type:execution_rolled_forward and rolled_forward_at', async () => {
    const rec = makeRecorder();
    const { srv, url } = await startGraphMock(rec.handler);
    try {
      const writer = createAuditWriter({ config: { graphUrl: url }, logger: createMemoryLogger() });
      await writer.recordRolledForward({
        execution_id: 'e',
        token_urn: 't',
        failure_reason: 'WRITE_TARGET_ERROR',
        failure_detail: { status: 500 },
        rollforward_sent_to: 'Nomos',
      });
      const data = rec.calls[0].body.data;
      assert.equal(data.event_type, 'execution_rolled_forward');
      assert.equal(data.failure_reason, 'WRITE_TARGET_ERROR');
      assert.equal(data.rollforward_sent_to, 'Nomos');
      assert.ok(data.rolled_forward_at);
    } finally {
      srv.close();
    }
  });

  it('9. On Graph 500, returns {ok:false, reason:graph_error} without throwing', async () => {
    const logger = createMemoryLogger();
    const { srv, url } = await startGraphMock(() => ({ status: 500, response: { error: 'boom' } }));
    try {
      const writer = createAuditWriter({ config: { graphUrl: url }, logger });
      const result = await writer.recordAttempt({ execution_id: 'e', token_urn: 't' });
      assert.equal(result.ok, false);
      assert.equal(result.reason, 'graph_error');
      assert.ok(result.urn);
      assert.ok(logger.entries.find((e) => e.event === 'audit_write_failed'));
    } finally {
      srv.close();
    }
  });

  it('10. On network error, returns {ok:false, reason:network_error} without throwing', async () => {
    // Start and immediately close the server to force ECONNREFUSED.
    const { srv, url } = await startGraphMock(() => ({}));
    await new Promise((resolve) => srv.close(resolve));

    const logger = createMemoryLogger();
    const writer = createAuditWriter({ config: { graphUrl: url }, logger });
    const result = await writer.recordAttempt({ execution_id: 'e', token_urn: 't' });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'network_error');
    assert.ok(logger.entries.find((e) => e.event === 'audit_write_failed'));
  });
});
