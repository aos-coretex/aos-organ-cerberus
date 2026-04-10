import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { markSpent } from '../lib/graph-adapter.js';

const GRAPH_URL = 'http://127.0.0.1:4020';
const TOKEN_URN = 'urn:graphheight:authorization_token:test-markspent';
const EXEC_ID = 'urn:llm-ops:execution:test-1';

const originalFetch = globalThis.fetch;

function mockFetch(handler) {
  globalThis.fetch = async (url, opts) => handler(url, opts);
}

describe('Graph Adapter — markSpent', () => {
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('1. markSpent succeeds when Graph returns 200 (blockchain source)', async () => {
    mockFetch(async (url) => {
      assert.match(url, /\/adapter\/markSpent$/);
      return { ok: true, status: 200, json: async () => ({ status: 'spent' }) };
    });
    const result = await markSpent(GRAPH_URL, TOKEN_URN, EXEC_ID);
    assert.deepEqual(result, { status: 'spent', source: 'blockchain' });
  });

  it('2. markSpent falls back to updateConcept (PATCH) on 501', async () => {
    let patchCalled = false;
    mockFetch(async (url, opts) => {
      if (url.includes('/adapter/markSpent')) {
        return { ok: false, status: 501, json: async () => ({}) };
      }
      if (opts.method === 'PATCH' && url.includes(`/concepts/${encodeURIComponent(TOKEN_URN)}`)) {
        patchCalled = true;
        return { ok: true, status: 200, json: async () => ({ status: 'updated' }) };
      }
      throw new Error(`unexpected fetch to ${url}`);
    });
    const result = await markSpent(GRAPH_URL, TOKEN_URN, EXEC_ID);
    assert.equal(patchCalled, true);
    assert.deepEqual(result, { status: 'spent', source: 'concept-fallback' });
  });

  it('3. markSpent throws on 500 (caller must DENY with GRAPHHEIGHT_UNREACHABLE)', async () => {
    mockFetch(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    await assert.rejects(
      () => markSpent(GRAPH_URL, TOKEN_URN, EXEC_ID),
      /markSpent upstream error: 500/,
    );
  });

  it('4. Concept-fallback PATCH body contains {data: {spent:true, spent_at, spent_by_execution}}', async () => {
    let capturedBody;
    mockFetch(async (url, opts) => {
      if (url.includes('/adapter/markSpent')) {
        return { ok: false, status: 501, json: async () => ({}) };
      }
      capturedBody = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({}) };
    });
    await markSpent(GRAPH_URL, TOKEN_URN, EXEC_ID);
    assert.ok(capturedBody.data);
    assert.equal(capturedBody.data.spent, true);
    assert.equal(typeof capturedBody.data.spent_at, 'string');
    assert.equal(capturedBody.data.spent_by_execution, EXEC_ID);
    // spent_at should be ISO 8601
    assert.match(capturedBody.data.spent_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it('5. All outbound calls include X-Organ-Name: Cerberus', async () => {
    const headers = [];
    mockFetch(async (url, opts) => {
      headers.push(opts?.headers?.['X-Organ-Name']);
      if (url.includes('/adapter/markSpent')) {
        return { ok: false, status: 501, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    await markSpent(GRAPH_URL, TOKEN_URN, EXEC_ID);
    assert.ok(headers.every((h) => h === 'Cerberus'), `headers: ${JSON.stringify(headers)}`);
  });
});
