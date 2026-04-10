/**
 * Anti-leak tests — audit records must NEVER contain credential values,
 * token signatures, or any secret material. These tests use a fixture
 * credential string and grep every outgoing audit HTTP body for it.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAuditWriter } from '../lib/audit-writer.js';
import { createExecutionEngine } from '../lib/execution-engine.js';
import { createMemoryLogger } from '../lib/logger.js';

const SECRET = 'SECRET-FIXTURE-VALUE-12345';

function startGraphMock() {
  const requests = [];
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        requests.push({
          url: req.url,
          method: req.method,
          rawBody: body,
          body: body ? JSON.parse(body) : null,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, url: `http://127.0.0.1:${addr.port}`, requests });
    });
  });
}

function greppedFor(requests, needle) {
  return requests.filter((r) => r.rawBody.includes(needle));
}

describe('Audit Writer — no-secrets', () => {
  it('1. Full happy-path execute writes audit entries, none contain the credential value', async () => {
    const { srv, url, requests } = await startGraphMock();
    try {
      const auditWriter = createAuditWriter({
        config: { graphUrl: url },
        logger: createMemoryLogger(),
      });

      // Build a minimal engine whose executor does NOT forward credential.value
      // anywhere (execute is stubbed).
      const credential = { generation: 1, value: SECRET };
      const credentialStore = {
        acquire: () => credential,
        release: () => {},
      };
      const validator = {
        validate: async () => ({
          valid: true,
          token: {
            scope: { targets: ['urn:t:a'], action_types: ['x'], ttl_seconds: 3600, conditions: [] },
            issued_at: new Date().toISOString(),
            ap_reference: 'urn:llm-ops:apm:a',
            ruling_reference: 'urn:llm-ops:ruling:r',
          },
        }),
      };
      const executors = {
        has: () => true,
        execute: async () => ({ ok: true, result: { urn: 'urn:llm-ops:x:y', status: 'created' } }),
      };
      const spine = { broadcast: async () => {}, send: async () => {} };
      const engine = createExecutionEngine({
        config: { graphUrl: url, requiredAtmSourceOrgan: 'Thalamus' },
        validator,
        credentialStore,
        executors,
        spine,
        logger: createMemoryLogger(),
        auditWriter,
        deps: { markSpent: async () => ({ status: 'spent', source: 'blockchain' }) },
      });

      await engine.execute({
        atm: { type: 'ATM', source_organ: 'Thalamus', payload: { token_urn: 'urn:graphheight:authorization_token:tx' } },
        request: { action_type: 'x', targets: ['urn:t:a'], credential_name: 'graphheight-write', payload: {}, conditionState: {} },
      });

      // Let fire-and-forget audit writes drain.
      await new Promise((resolve) => setTimeout(resolve, 20));

      assert.ok(requests.length >= 3, `expected at least 3 audit writes, got ${requests.length}`);
      const leaks = greppedFor(requests, SECRET);
      assert.equal(leaks.length, 0, `credential value leaked in ${leaks.length} audit bodies`);
    } finally {
      srv.close();
    }
  });

  it('2. credential_rotated audit record has old/new generation but no value fields', async () => {
    const { srv, url, requests } = await startGraphMock();
    try {
      const auditWriter = createAuditWriter({
        config: { graphUrl: url },
        logger: createMemoryLogger(),
      });
      await auditWriter.recordCredentialRotated({
        credential_name: 'graphheight-write',
        old_generation: 1,
        new_generation: 2,
      });
      const data = requests[0].body.data;
      assert.equal(data.credential_name, 'graphheight-write');
      assert.equal(data.old_generation, 1);
      assert.equal(data.new_generation, 2);
      assert.equal(data.old_value, undefined);
      assert.equal(data.new_value, undefined);
      assert.equal(data.current_value, undefined);
      assert.equal(data.value, undefined);
    } finally {
      srv.close();
    }
  });

  it('3. execution_attempt record contains credential_name (reference) but no credential value', async () => {
    const { srv, url, requests } = await startGraphMock();
    try {
      const auditWriter = createAuditWriter({
        config: { graphUrl: url },
        logger: createMemoryLogger(),
      });
      await auditWriter.recordAttempt({
        execution_id: 'urn:llm-ops:execution:e',
        token_urn: 'urn:graphheight:authorization_token:t',
        action_type: 'graph_concept_upsert',
        targets: ['urn:t:a'],
        credential_name: 'graphheight-write',
      });
      const raw = requests[0].rawBody;
      assert.equal(raw.includes('graphheight-write'), true, 'credential_name should be present as a reference');
      assert.equal(raw.includes(SECRET), false, 'credential value must not appear');
      assert.equal(raw.includes('"value"'), false, 'no `value` field');
    } finally {
      srv.close();
    }
  });

  it('4. grep across all outgoing audit bodies for fixture SECRET returns zero matches', async () => {
    const { srv, url, requests } = await startGraphMock();
    try {
      const auditWriter = createAuditWriter({
        config: { graphUrl: url },
        logger: createMemoryLogger(),
      });
      // Exercise every writer entry point.
      await auditWriter.recordAttempt({ execution_id: 'e1', token_urn: 't1', credential_name: 'graphheight-write' });
      await auditWriter.recordDenied({ execution_id: 'e2', token_urn: 't2', reason: 'TOKEN_SPENT', severity: 'error', detail: {} });
      await auditWriter.recordCommitted({ execution_id: 'e3', token_urn: 't3', spent_via: 'blockchain' });
      await auditWriter.recordCompleted({ execution_id: 'e4', token_urn: 't4', action_type: 'x', result: { urn: 'u', status: 'created' } });
      await auditWriter.recordRolledForward({ execution_id: 'e5', token_urn: 't5', failure_reason: 'WRITE_TARGET_ERROR', failure_detail: {}, rollforward_sent_to: 'Nomos' });
      await auditWriter.recordCredentialRotated({ credential_name: 'c', old_generation: 1, new_generation: 2 });

      const combined = requests.map((r) => r.rawBody).join('\n');
      assert.equal(combined.includes(SECRET), false, 'SECRET must not appear in any audit body');
    } finally {
      srv.close();
    }
  });
});
