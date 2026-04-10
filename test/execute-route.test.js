import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createExecuteRoutes } from '../server/routes/execute.js';

const TOKEN_URN = 'urn:graphheight:authorization_token:route-exec';

function post(server, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const addr = server.address();
    const opts = {
      hostname: '127.0.0.1',
      port: addr.port,
      path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    };
    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function validAtm() {
  return { type: 'ATM', source_organ: 'Thalamus', target_organ: 'Cerberus', payload: { token_urn: TOKEN_URN } };
}

function validRequest() {
  return { action_type: 'x', targets: [], credential_name: 'c', payload: {}, conditionState: {} };
}

function buildServerWith(engineOverride) {
  const app = express();
  app.use(express.json());
  app.use(createExecuteRoutes({ executionEngine: engineOverride }));
  return new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

describe('POST /execute', () => {
  it('1. valid execution → 200 { status:executed, result }', async () => {
    const engine = {
      execute: async () => ({
        execution_id: 'urn:llm-ops:execution:ok',
        token_urn: TOKEN_URN,
        status: 'executed',
        result: { urn: 'urn:llm-ops:test:c', status: 'created' },
      }),
    };
    const server = await buildServerWith(engine);
    try {
      const res = await post(server, '/execute', { atm: validAtm(), request: validRequest() });
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'executed');
      assert.ok(res.body.result);
    } finally {
      server.close();
    }
  });

  it('2. denied → 403 { status:denied, reason }', async () => {
    const engine = {
      execute: async () => ({
        execution_id: 'urn:llm-ops:execution:d',
        token_urn: TOKEN_URN,
        status: 'denied',
        reason: 'TOKEN_EXPIRED',
        detail: {},
      }),
    };
    const server = await buildServerWith(engine);
    try {
      const res = await post(server, '/execute', { atm: validAtm(), request: validRequest() });
      assert.equal(res.status, 403);
      assert.equal(res.body.status, 'denied');
      assert.equal(res.body.reason, 'TOKEN_EXPIRED');
    } finally {
      server.close();
    }
  });

  it('3. execution_failed (rollforward) → 202 { status:execution_failed, rollforward_sent:true }', async () => {
    const engine = {
      execute: async () => ({
        execution_id: 'urn:llm-ops:execution:f',
        token_urn: TOKEN_URN,
        status: 'execution_failed',
        reason: 'WRITE_TARGET_ERROR',
        detail: { status: 500 },
        rollforward_sent: true,
      }),
    };
    const server = await buildServerWith(engine);
    try {
      const res = await post(server, '/execute', { atm: validAtm(), request: validRequest() });
      assert.equal(res.status, 202);
      assert.equal(res.body.status, 'execution_failed');
      assert.equal(res.body.rollforward_sent, true);
    } finally {
      server.close();
    }
  });

  it('4. missing body → 400', async () => {
    const engine = { execute: async () => { throw new Error('should not be called'); } };
    const server = await buildServerWith(engine);
    try {
      const res = await post(server, '/execute', {});
      assert.equal(res.status, 400);
      assert.match(res.body.error, /atm and request are required/);
    } finally {
      server.close();
    }
  });

  it('5. Repeat execution with same token → first 200, second 403 TOKEN_SPENT (full loop)', async () => {
    // Stateful mock: first call succeeds; second call reports TOKEN_SPENT.
    let callCount = 0;
    const engine = {
      execute: async () => {
        callCount++;
        if (callCount === 1) {
          return {
            execution_id: 'urn:llm-ops:execution:first',
            token_urn: TOKEN_URN,
            status: 'executed',
            result: { urn: 'urn:llm-ops:test:c', status: 'created' },
          };
        }
        return {
          execution_id: 'urn:llm-ops:execution:second',
          token_urn: TOKEN_URN,
          status: 'denied',
          reason: 'TOKEN_SPENT',
          detail: { source: 'blockchain' },
        };
      },
    };
    const server = await buildServerWith(engine);
    try {
      const first = await post(server, '/execute', { atm: validAtm(), request: validRequest() });
      const second = await post(server, '/execute', { atm: validAtm(), request: validRequest() });
      assert.equal(first.status, 200);
      assert.equal(second.status, 403);
      assert.equal(second.body.reason, 'TOKEN_SPENT');
    } finally {
      server.close();
    }
  });
});
