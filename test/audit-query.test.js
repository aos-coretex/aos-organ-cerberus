/**
 * Audit Query tests — verify the query filter shape against a local mock.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { getAuditTrailByExecutionId } from '../lib/audit-query.js';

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

describe('Audit Query', () => {
  it('1. POSTs to /query with type:cerberus_audit and data.execution_id filter', async () => {
    let captured;
    const { srv, url } = await startGraphMock((req, body) => {
      captured = { method: req.method, url: req.url, body };
      return { status: 200, response: { rows: [] } };
    });
    try {
      await getAuditTrailByExecutionId(url, 'urn:llm-ops:execution:e1');
      assert.equal(captured.method, 'POST');
      assert.equal(captured.url, '/query');
      assert.equal(captured.body.type, 'cerberus_audit');
      assert.equal(captured.body.where['data.execution_id'], 'urn:llm-ops:execution:e1');
      assert.equal(captured.body.order_by, 'created_at');
    } finally {
      srv.close();
    }
  });

  it('2. returns an array of audit data objects', async () => {
    const rows = [
      { data: { event_type: 'execution_attempt', execution_id: 'e', attempted_at: '2026-04-10T00:00:00Z' } },
      { data: { event_type: 'execution_committed', execution_id: 'e', committed_at: '2026-04-10T00:00:01Z' } },
      { data: { event_type: 'execution_completed', execution_id: 'e', completed_at: '2026-04-10T00:00:02Z' } },
    ];
    const { srv, url } = await startGraphMock(() => ({ status: 200, response: { rows } }));
    try {
      const trail = await getAuditTrailByExecutionId(url, 'e');
      assert.equal(trail.length, 3);
      assert.equal(trail[0].event_type, 'execution_attempt');
      assert.equal(trail[2].event_type, 'execution_completed');
    } finally {
      srv.close();
    }
  });

  it('3. returns empty array when Graph has no matches', async () => {
    const { srv, url } = await startGraphMock(() => ({ status: 200, response: { rows: [] } }));
    try {
      const trail = await getAuditTrailByExecutionId(url, 'missing');
      assert.deepEqual(trail, []);
    } finally {
      srv.close();
    }
  });

  it('4. throws on Graph error (caller must handle)', async () => {
    const { srv, url } = await startGraphMock(() => ({ status: 500, response: { error: 'boom' } }));
    try {
      await assert.rejects(
        getAuditTrailByExecutionId(url, 'e'),
        /audit query failed: 500/,
      );
    } finally {
      srv.close();
    }
  });
});
