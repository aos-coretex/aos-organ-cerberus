import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createValidateRoutes } from '../server/routes/validate.js';
import { createTokenValidator } from '../lib/token-validator.js';

const CONFIG = {
  graphUrl: 'http://127.0.0.1:4020',
  requiredAtmSourceOrgan: 'Thalamus',
};

const TOKEN_URN = 'urn:graphheight:authorization_token:route-test';

function freshTokenConcept() {
  return {
    scope: {
      targets: ['urn:t:a'],
      action_types: ['write'],
      ttl_seconds: 3600,
      conditions: [],
    },
    issued_by: 'Nomos',
    issued_at: new Date().toISOString(),
    urn_format_version: 'interim',
  };
}

function validAtm() {
  return {
    type: 'ATM',
    source_organ: 'Thalamus',
    target_organ: 'Cerberus',
    payload: { token_urn: TOKEN_URN },
  };
}

function validRequest() {
  return { targets: ['urn:t:a'], action_type: 'write', conditionState: {} };
}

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

function buildApp(deps) {
  const validator = createTokenValidator({ config: CONFIG, deps });
  const app = express();
  app.use(express.json());
  app.use(createValidateRoutes({ validator }));
  return app;
}

describe('POST /validate — dry-run route', () => {
  let server;
  let mutableSpent = { spent: false, source: 'blockchain' };

  before(async () => {
    const app = buildApp({
      getTokenConcept: async () => freshTokenConcept(),
      checkSpent: async () => mutableSpent,
      verifySignature: () => ({ valid: true, reason: null }),
    });
    server = await new Promise((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  it('1. valid atm+request → 200 { valid:true, token_urn, scope }', async () => {
    mutableSpent = { spent: false, source: 'blockchain' };
    const res = await post(server, '/validate', { atm: validAtm(), request: validRequest() });
    assert.equal(res.status, 200);
    assert.equal(res.body.valid, true);
    assert.equal(res.body.token_urn, TOKEN_URN);
    assert.ok(res.body.scope);
    assert.deepEqual(res.body.scope.targets, ['urn:t:a']);
  });

  it('2. missing body → 400', async () => {
    const res = await post(server, '/validate', {});
    assert.equal(res.status, 400);
    assert.match(res.body.error, /atm and request are required/);
  });

  it('3. bad source_organ → 200 { valid:false, reason:SOURCE_ORGAN_INVALID }', async () => {
    const atm = { ...validAtm(), source_organ: 'Cortex' };
    const res = await post(server, '/validate', { atm, request: validRequest() });
    assert.equal(res.status, 200);
    assert.equal(res.body.valid, false);
    assert.equal(res.body.reason, 'SOURCE_ORGAN_INVALID');
  });

  it('4. validator bubbles unexpected error → 503 { valid:false, reason:GRAPHHEIGHT_UNREACHABLE }', async () => {
    // Build a separate app whose validator throws a raw exception (bypassing
    // the normal fail-closed path) to exercise the route's 503 branch.
    const throwingApp = buildApp({
      getTokenConcept: async () => freshTokenConcept(),
      checkSpent: async () => ({ spent: false, source: 'blockchain' }),
      verifySignature: () => ({ valid: true, reason: null }),
    });
    // Wrap the validator with one that always throws
    const breakingValidator = {
      validate: async () => { throw new Error('simulated outage'); },
    };
    const express2 = (await import('express')).default;
    const app2 = express2();
    app2.use(express2.json());
    app2.use(createValidateRoutes({ validator: breakingValidator }));

    const srv2 = await new Promise((resolve) => {
      const s = app2.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const res = await post(srv2, '/validate', { atm: validAtm(), request: validRequest() });
      assert.equal(res.status, 503);
      assert.equal(res.body.valid, false);
      assert.equal(res.body.reason, 'GRAPHHEIGHT_UNREACHABLE');
      assert.match(res.body.error, /simulated outage/);
    } finally {
      await new Promise((resolve) => srv2.close(resolve));
    }
    void throwingApp;
  });

  it('5. second call with SPENT flipped → 200 { valid:false, reason:TOKEN_SPENT }', async () => {
    mutableSpent = { spent: true, source: 'blockchain' };
    const res = await post(server, '/validate', { atm: validAtm(), request: validRequest() });
    assert.equal(res.status, 200);
    assert.equal(res.body.valid, false);
    assert.equal(res.body.reason, 'TOKEN_SPENT');
  });
});
