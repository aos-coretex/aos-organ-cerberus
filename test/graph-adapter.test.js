import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { checkSpent, getTokenConcept } from '../lib/graph-adapter.js';

const GRAPH_URL = 'http://127.0.0.1:4020';
const TOKEN_URN = 'urn:graphheight:authorization_token:2026-04-10T00:00:00.000Z-abcd1234';

const originalFetch = globalThis.fetch;

function mockFetch(handler) {
  globalThis.fetch = async (url, opts) => handler(url, opts);
}

describe('Graph Adapter — Cerberus', () => {
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('1. checkSpent returns { spent:false, source:blockchain } on 200 + {spent:false}', async () => {
    mockFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ spent: false }),
    }));
    const result = await checkSpent(GRAPH_URL, TOKEN_URN);
    assert.deepEqual(result, { spent: false, source: 'blockchain' });
  });

  it('2. checkSpent returns { spent:true, source:blockchain } on 200 + {spent:true}', async () => {
    mockFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ spent: true }),
    }));
    const result = await checkSpent(GRAPH_URL, TOKEN_URN);
    assert.deepEqual(result, { spent: true, source: 'blockchain' });
  });

  it('3. checkSpent falls back to concept read when primary returns 501', async () => {
    let calls = 0;
    mockFetch(async (url) => {
      calls++;
      if (url.includes('/adapter/checkSpent')) {
        return { ok: false, status: 501, json: async () => ({}) };
      }
      // Fallback concept read
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { spent: false } }),
      };
    });
    const result = await checkSpent(GRAPH_URL, TOKEN_URN);
    assert.equal(calls, 2);
    assert.deepEqual(result, { spent: false, source: 'concept-fallback' });
  });

  it('4. concept-fallback reads data.spent === true', async () => {
    mockFetch(async (url) => {
      if (url.includes('/adapter/checkSpent')) {
        return { ok: false, status: 501, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { spent: true } }),
      };
    });
    const result = await checkSpent(GRAPH_URL, TOKEN_URN);
    assert.deepEqual(result, { spent: true, source: 'concept-fallback' });
  });

  it('5. concept-fallback returns spent:false on 404 (so validator raises TOKEN_NOT_FOUND)', async () => {
    mockFetch(async (url) => {
      if (url.includes('/adapter/checkSpent')) {
        return { ok: false, status: 501, json: async () => ({}) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
    const result = await checkSpent(GRAPH_URL, TOKEN_URN);
    assert.deepEqual(result, { spent: false, source: 'concept-fallback' });
  });

  it('6. checkSpent throws on 500 (caller must DENY with GRAPHHEIGHT_UNREACHABLE)', async () => {
    mockFetch(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    await assert.rejects(() => checkSpent(GRAPH_URL, TOKEN_URN), /checkSpent upstream error: 500/);
  });

  it('7. getTokenConcept returns concept data on 200', async () => {
    const data = {
      scope: { targets: ['urn:t:a'], action_types: ['write'], ttl_seconds: 3600, conditions: [] },
      issued_by: 'Nomos',
      issued_at: new Date().toISOString(),
    };
    mockFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ urn: TOKEN_URN, data }),
    }));
    const result = await getTokenConcept(GRAPH_URL, TOKEN_URN);
    assert.deepEqual(result, data);
  });

  it('8. getTokenConcept returns null on 404', async () => {
    mockFetch(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    const result = await getTokenConcept(GRAPH_URL, TOKEN_URN);
    assert.equal(result, null);
  });

  it('9. All outbound calls include X-Organ-Name: Cerberus header', async () => {
    const seenHeaders = [];
    mockFetch(async (url, opts) => {
      seenHeaders.push(opts?.headers?.['X-Organ-Name']);
      if (url.includes('/adapter/checkSpent')) {
        return { ok: true, status: 200, json: async () => ({ spent: false }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: {} }) };
    });
    await checkSpent(GRAPH_URL, TOKEN_URN);
    await getTokenConcept(GRAPH_URL, TOKEN_URN);
    assert.ok(seenHeaders.every((h) => h === 'Cerberus'), `headers: ${JSON.stringify(seenHeaders)}`);
  });
});
