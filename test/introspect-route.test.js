import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createIntrospectRoutes } from '../server/routes/introspect.js';
import { createDenialCounter } from '../lib/denial-counter.js';
import { createExecutionStats } from '../lib/execution-stats.js';

function get(server, path) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const opts = {
      hostname: '127.0.0.1',
      port: addr.port,
      path,
      method: 'GET',
    };
    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    req.end();
  });
}

function makeCredentialStore({ total = 3, loaded = 2, missing = 1 } = {}) {
  return {
    status: () => ({
      total,
      loaded,
      missing,
      credentials: [],
    }),
  };
}

function buildServer({ denialCounter, credentialStore, executionStats }) {
  const app = express();
  app.use(createIntrospectRoutes({ denialCounter, credentialStore, executionStats }));
  return new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

describe('GET /introspect', () => {
  it('1. Empty state → 200 with { denials, credentials, executions }', async () => {
    const server = await buildServer({
      denialCounter: createDenialCounter(),
      credentialStore: makeCredentialStore(),
      executionStats: createExecutionStats(),
    });
    try {
      const res = await get(server, '/introspect');
      assert.equal(res.status, 200);
      assert.ok(res.body.denials);
      assert.ok(res.body.credentials);
      assert.ok(res.body.executions);
      assert.equal(res.body.denials.total_denials, 0);
      assert.equal(res.body.executions.total_attempted, 0);
    } finally {
      server.close();
    }
  });

  it('2. After several denials, denials.by_reason is populated', async () => {
    const denialCounter = createDenialCounter();
    denialCounter.record('TOKEN_SPENT');
    denialCounter.record('TOKEN_SPENT');
    denialCounter.record('TOKEN_EXPIRED');
    const server = await buildServer({
      denialCounter,
      credentialStore: makeCredentialStore(),
      executionStats: createExecutionStats(),
    });
    try {
      const res = await get(server, '/introspect');
      assert.equal(res.status, 200);
      assert.equal(res.body.denials.total_denials, 3);
      assert.equal(res.body.denials.by_reason.TOKEN_SPENT, 2);
      assert.equal(res.body.denials.by_reason.TOKEN_EXPIRED, 1);
      assert.equal(res.body.denials.by_category.validation, 3);
    } finally {
      server.close();
    }
  });

  it('3. credentials section reports total/loaded/missing from credentialStore', async () => {
    const server = await buildServer({
      denialCounter: createDenialCounter(),
      credentialStore: makeCredentialStore({ total: 5, loaded: 4, missing: 1 }),
      executionStats: createExecutionStats(),
    });
    try {
      const res = await get(server, '/introspect');
      assert.equal(res.body.credentials.total, 5);
      assert.equal(res.body.credentials.loaded, 4);
      assert.equal(res.body.credentials.missing, 1);
      // Values must NEVER leak — introspect must not include raw credential list
      assert.equal(res.body.credentials.credentials, undefined);
    } finally {
      server.close();
    }
  });

  it('4. executions section reports non-zero counts after activity', async () => {
    const executionStats = createExecutionStats();
    for (let i = 0; i < 4; i++) executionStats.recordAttempt();
    executionStats.recordExecuted();
    executionStats.recordExecuted();
    executionStats.recordRolledForward();
    // 4 attempts, 2 executed, 1 rolled → 1 denied
    const server = await buildServer({
      denialCounter: createDenialCounter(),
      credentialStore: makeCredentialStore(),
      executionStats,
    });
    try {
      const res = await get(server, '/introspect');
      assert.equal(res.body.executions.total_attempted, 4);
      assert.equal(res.body.executions.total_executed, 2);
      assert.equal(res.body.executions.total_rolled_forward, 1);
      assert.equal(res.body.executions.total_denied, 1);
      assert.equal(res.body.executions.denial_rate, 0.25);
    } finally {
      server.close();
    }
  });
});
