/**
 * GET /executions/:id — route tests with mock Graph backing store.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createExecutionsRoutes } from '../server/routes/executions.js';

function get(server, path) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const opts = { hostname: '127.0.0.1', port: addr.port, path, method: 'GET' };
    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    req.end();
  });
}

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

function buildCerberusServer(graphUrl) {
  const app = express();
  app.use(createExecutionsRoutes({ config: { graphUrl } }));
  return new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

describe('GET /executions/:id', () => {
  it('1. recent execution with trail → 200 { execution_id, trail }', async () => {
    const trail = [
      { data: { event_type: 'execution_attempt', execution_id: 'e1', attempted_at: '2026-04-10T00:00:00Z' } },
      { data: { event_type: 'execution_committed', execution_id: 'e1', committed_at: '2026-04-10T00:00:01Z' } },
      { data: { event_type: 'execution_completed', execution_id: 'e1', completed_at: '2026-04-10T00:00:02Z' } },
    ];
    const graph = await startGraphMock(() => ({ status: 200, response: { rows: trail } }));
    const cerb  = await buildCerberusServer(graph.url);
    try {
      const res = await get(cerb, '/executions/e1');
      assert.equal(res.status, 200);
      assert.equal(res.body.execution_id, 'e1');
      assert.equal(res.body.trail.length, 3);
      assert.equal(res.body.trail[0].event_type, 'execution_attempt');
    } finally {
      cerb.close();
      graph.srv.close();
    }
  });

  it('2. unknown execution_id → 404', async () => {
    const graph = await startGraphMock(() => ({ status: 200, response: { rows: [] } }));
    const cerb  = await buildCerberusServer(graph.url);
    try {
      const res = await get(cerb, '/executions/nope');
      assert.equal(res.status, 404);
      assert.match(res.body.error, /No audit records/);
      assert.equal(res.body.execution_id, 'nope');
    } finally {
      cerb.close();
      graph.srv.close();
    }
  });

  it('3. Graph error → 503', async () => {
    const graph = await startGraphMock(() => ({ status: 500, response: { error: 'boom' } }));
    const cerb  = await buildCerberusServer(graph.url);
    try {
      const res = await get(cerb, '/executions/anything');
      assert.equal(res.status, 503);
      assert.match(res.body.error, /audit query failed/);
    } finally {
      cerb.close();
      graph.srv.close();
    }
  });

  it('4. URL-encoded execution_id is decoded before querying', async () => {
    let capturedFilter;
    const graph = await startGraphMock((_req, body) => {
      capturedFilter = body.where['data.execution_id'];
      return { status: 200, response: { rows: [{ data: { event_type: 'execution_attempt', execution_id: capturedFilter } }] } };
    });
    const cerb = await buildCerberusServer(graph.url);
    try {
      const encoded = encodeURIComponent('urn:llm-ops:execution:e-with-colons:123');
      const res = await get(cerb, `/executions/${encoded}`);
      assert.equal(res.status, 200);
      assert.equal(capturedFilter, 'urn:llm-ops:execution:e-with-colons:123');
      assert.equal(res.body.execution_id, 'urn:llm-ops:execution:e-with-colons:123');
    } finally {
      cerb.close();
      graph.srv.close();
    }
  });
});
