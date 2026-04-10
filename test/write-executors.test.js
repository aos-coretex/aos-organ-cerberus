import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createWriteExecutors } from '../lib/write-executors.js';
import { createMemoryLogger } from '../lib/logger.js';

const CONFIG = { graphUrl: 'http://127.0.0.1:4020' };

const originalFetch = globalThis.fetch;
function mockFetch(handler) {
  globalThis.fetch = async (url, opts) => handler(url, opts);
}

function validRequest() {
  return {
    action_type: 'graph_concept_upsert',
    payload: {
      concept_urn: 'urn:llm-ops:test:concept-1',
      concept_type: 'test_concept',
      concept_data: { key: 'value' },
    },
  };
}

const CREDENTIAL = { generation: 7, value: 'bearer-fixture-SECRET-0xfeed0001' };

describe('Write Executors — dispatcher', () => {
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('1. graph_concept_upsert successful path → {ok:true, result:{urn,status}}', async () => {
    mockFetch(async (url, opts) => {
      assert.equal(opts.method, 'POST');
      assert.match(url, /\/concepts$/);
      return {
        ok: true,
        status: 201,
        json: async () => ({ urn: 'urn:llm-ops:test:concept-1', status: 'created' }),
      };
    });
    const logger = createMemoryLogger();
    const executors = createWriteExecutors({ config: CONFIG, logger });
    const result = await executors.execute(validRequest(), CREDENTIAL);
    assert.equal(result.ok, true);
    assert.deepEqual(result.result, { urn: 'urn:llm-ops:test:concept-1', status: 'created' });
  });

  it('2. Missing concept_urn → {ok:false, reason:MALFORMED_REQUEST}', async () => {
    const logger = createMemoryLogger();
    const executors = createWriteExecutors({ config: CONFIG, logger });
    const req = validRequest();
    delete req.payload.concept_urn;
    const result = await executors.execute(req, CREDENTIAL);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'MALFORMED_REQUEST');
  });

  it('3. Graph 500 response → {ok:false, reason:WRITE_TARGET_ERROR}', async () => {
    mockFetch(async () => ({
      ok: false,
      status: 500,
      text: async () => 'internal server error',
    }));
    const logger = createMemoryLogger();
    const executors = createWriteExecutors({ config: CONFIG, logger });
    const result = await executors.execute(validRequest(), CREDENTIAL);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'WRITE_TARGET_ERROR');
    assert.equal(result.detail.status, 500);
  });

  it('4. Unknown action_type → {ok:false, reason:UNKNOWN_ACTION_TYPE}', async () => {
    const logger = createMemoryLogger();
    const executors = createWriteExecutors({ config: CONFIG, logger });
    const result = await executors.execute(
      { action_type: 'filesystem_write', payload: {} },
      CREDENTIAL,
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'UNKNOWN_ACTION_TYPE');
    assert.equal(result.detail.action_type, 'filesystem_write');
  });

  it('5. Authorization header is Bearer <credential.value>', async () => {
    let capturedHeaders;
    mockFetch(async (url, opts) => {
      capturedHeaders = opts.headers;
      return { ok: true, status: 201, json: async () => ({ urn: 'x', status: 'created' }) };
    });
    const logger = createMemoryLogger();
    const executors = createWriteExecutors({ config: CONFIG, logger });
    await executors.execute(validRequest(), CREDENTIAL);
    assert.equal(capturedHeaders['Authorization'], `Bearer ${CREDENTIAL.value}`);
    assert.equal(capturedHeaders['X-Organ-Name'], 'Cerberus');
  });

  it('6. has(action_type) reports executor presence', () => {
    const logger = createMemoryLogger();
    const executors = createWriteExecutors({ config: CONFIG, logger });
    assert.equal(executors.has('graph_concept_upsert'), true);
    assert.equal(executors.has('filesystem_write'), false);
    assert.equal(executors.has('unknown'), false);
  });

  it('7. Credential value NEVER appears in logger entries', async () => {
    mockFetch(async () => ({ ok: false, status: 500, text: async () => 'boom' }));
    const logger = createMemoryLogger();
    const executors = createWriteExecutors({ config: CONFIG, logger });
    await executors.execute(validRequest(), CREDENTIAL);
    const serialized = JSON.stringify(logger.entries);
    assert.equal(serialized.includes(CREDENTIAL.value), false, 'credential value leaked to logger');
  });

  it('8. Credential value NEVER appears in result object', async () => {
    mockFetch(async () => ({ ok: false, status: 500, text: async () => 'boom' }));
    const logger = createMemoryLogger();
    const executors = createWriteExecutors({ config: CONFIG, logger });
    const result = await executors.execute(validRequest(), CREDENTIAL);
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes(CREDENTIAL.value), false, 'credential value leaked to result');
  });
});
