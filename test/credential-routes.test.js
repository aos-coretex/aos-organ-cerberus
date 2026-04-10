import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createCredentialRoutes } from '../server/routes/credentials.js';
import { createCredentialStore } from '../lib/credential-store.js';
import { createMemoryLogger } from '../lib/logger.js';

const REGISTERED = ['graphheight-write', 'radiant-write', 'missing-one'];

const FIXTURE_VALUES = {
  'graphheight-write': 'fixture-graphheight-ROUTE-SECRET-0xaa11bb22-value',
  'radiant-write':     'fixture-radiant-ROUTE-SECRET-0xcc33dd44-value',
};

function fakeReader(name) {
  return Object.prototype.hasOwnProperty.call(FIXTURE_VALUES, name)
    ? FIXTURE_VALUES[name]
    : null;
}

function get(server, path) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const opts = { hostname: '127.0.0.1', port: addr.port, path, method: 'GET' };
    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode,
        body: data ? JSON.parse(data) : null,
        raw: data,
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('GET /credentials/status', () => {
  let server;
  let credentialStore;

  before(async () => {
    const logger = createMemoryLogger();
    credentialStore = createCredentialStore({
      keychainService: 'test.cerberus.routes',
      registeredNames: REGISTERED,
      logger,
      readFromKeychain: fakeReader,
    });
    credentialStore.load();

    const app = express();
    app.use(express.json());
    app.use(createCredentialRoutes({ credentialStore }));
    server = await new Promise((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  it('1. 200 with { total, loaded, missing, credentials }', async () => {
    const res = await get(server, '/credentials/status');
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 3);
    assert.equal(res.body.loaded, 2);
    assert.equal(res.body.missing, 1);
    assert.ok(Array.isArray(res.body.credentials));
    assert.equal(res.body.credentials.length, 3);
  });

  it('2. Response body contains NO credential values (raw string scan)', async () => {
    // Acquire once to make refcount non-zero — ensures the entry is populated
    credentialStore.acquire('graphheight-write');
    const res = await get(server, '/credentials/status');
    for (const [name, value] of Object.entries(FIXTURE_VALUES)) {
      assert.equal(
        res.raw.includes(value),
        false,
        `response leaked credential value for ${name}`,
      );
    }
    // Sanity: names are present
    assert.match(res.raw, /graphheight-write/);
  });

  it('3. Each credential entry has expected fields and no `value` field', async () => {
    const res = await get(server, '/credentials/status');
    for (const entry of res.body.credentials) {
      assert.ok(Object.prototype.hasOwnProperty.call(entry, 'name'));
      assert.ok(Object.prototype.hasOwnProperty.call(entry, 'loaded'));
      assert.ok(Object.prototype.hasOwnProperty.call(entry, 'current_generation'));
      assert.ok(Object.prototype.hasOwnProperty.call(entry, 'current_refcount'));
      assert.equal(Object.prototype.hasOwnProperty.call(entry, 'value'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(entry, 'secret'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(entry, 'password'), false);
    }
  });

  it('4. After rotate, current_generation increments', async () => {
    const before = await get(server, '/credentials/status');
    const beforeGen = before.body.credentials.find((c) => c.name === 'radiant-write').current_generation;
    credentialStore.rotate('radiant-write');
    const after = await get(server, '/credentials/status');
    const afterGen = after.body.credentials.find((c) => c.name === 'radiant-write').current_generation;
    assert.ok(afterGen > beforeGen, `expected new generation > old (${afterGen} > ${beforeGen})`);
  });

  it('5. Missing credentials show loaded:false, generation:null', async () => {
    const res = await get(server, '/credentials/status');
    const missing = res.body.credentials.find((c) => c.name === 'missing-one');
    assert.ok(missing);
    assert.equal(missing.loaded, false);
    assert.equal(missing.current_generation, null);
    assert.equal(missing.current_refcount, 0);
  });
});
