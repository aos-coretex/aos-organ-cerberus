/**
 * CV test fixtures — shared harness for relay c0m-7 cv-*.test.js files.
 *
 * Each CV test uses buildCerberusApp() to spin up an Express app with the
 * full execution pipeline wired: validator, credential store, executors,
 * engine (with denial counter + broadcaster + stats + audit writer), and
 * the /execute route. The caller can override any component to target a
 * specific scenario (expired token, scope mismatch, executor failure, etc.).
 *
 * globalThis.fetch is replaced with a scenario-specific stub via
 * installGraphFetch() and restored by uninstallFetch() in after() hooks.
 * The fetch stub captures every outgoing request so tests can assert on
 * headers and bodies (e.g. X-Infrastructure-Exemption).
 *
 * This is the only CV test helper in Cerberus. Unit tests from earlier
 * relays remain self-contained (they do not import from this file).
 */

import http from 'node:http';
import express from 'express';
import { createTokenValidator } from '../../lib/token-validator.js';
import { createCredentialStore } from '../../lib/credential-store.js';
import { createWriteExecutors } from '../../lib/write-executors.js';
import { createExecutionEngine } from '../../lib/execution-engine.js';
import { createDenialCounter } from '../../lib/denial-counter.js';
import { createDenialBroadcaster } from '../../lib/denial-broadcaster.js';
import { createExecutionStats } from '../../lib/execution-stats.js';
import { createAuditWriter } from '../../lib/audit-writer.js';
import { createExecuteRoutes } from '../../server/routes/execute.js';
import { createMemoryLogger } from '../../lib/logger.js';

export const CONFIG = {
  name: 'Cerberus',
  port: 0,
  binding: '127.0.0.1',
  graphUrl: 'http://127.0.0.1:4020',
  spineUrl: 'http://127.0.0.1:4000',
  requiredAtmSourceOrgan: 'Thalamus',
  keychainService: 'com.coretex.cerberus.cv',
  registeredCredentials: ['graphheight-write'],
};

export const TOKEN_URN = 'urn:graphheight:authorization_token:cv-fixture-1';
export const AP_REF    = 'urn:llm-ops:apm:cv-ap-1';
export const RULING    = 'urn:llm-ops:ruling:cv-ruling-1';

export function validAtm(overrides = {}) {
  return {
    type: 'ATM',
    source_organ: 'Thalamus',
    target_organ: 'Cerberus',
    message_id: 'urn:llm-ops:atm:cv-1',
    timestamp: new Date().toISOString(),
    payload: {
      token_urn: TOKEN_URN,
      execution_request: validExecRequest(),
    },
    ...overrides,
  };
}

export function validExecRequest(overrides = {}) {
  return {
    action_type: 'graph_concept_upsert',
    targets: ['urn:t:a'],
    credential_name: 'graphheight-write',
    payload: {
      concept_urn: 'urn:llm-ops:test:concept-cv',
      concept_type: 'cv_test',
      concept_data: { source: 'cv' },
    },
    conditionState: {},
    ...overrides,
  };
}

export function freshTokenConcept(overrides = {}) {
  return {
    scope: {
      targets: ['urn:t:a'],
      action_types: ['graph_concept_upsert'],
      ttl_seconds: 3600,
      conditions: [],
    },
    issued_at: new Date().toISOString(),
    ap_reference: AP_REF,
    ruling_reference: RULING,
    urn_format_version: 'interim',
    ...overrides,
  };
}

export function expiredTokenConcept() {
  return freshTokenConcept({
    issued_at: new Date(Date.now() - 86400_000).toISOString(), // 1 day ago
    scope: { targets: ['urn:t:a'], action_types: ['graph_concept_upsert'], ttl_seconds: 60, conditions: [] },
  });
}

/**
 * Install a mocked globalThis.fetch that dispatches by (URL, method) to a
 * scenario map. Scenarios can return {status, body} or a function that
 * produces the response given (url, opts).
 *
 * Every call is captured in `recorder.calls` for post-hoc assertion.
 */
export function installGraphFetch(scenarios = {}) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method ?? 'GET', headers: { ...(opts.headers ?? {}) }, body: opts.body });
    for (const [pattern, handler] of Object.entries(scenarios)) {
      if (String(url).includes(pattern)) {
        const result = typeof handler === 'function' ? await handler(url, opts, calls.length) : handler;
        if (result == null) continue;
        const status = result.status ?? 200;
        const body = result.body ?? {};
        return {
          ok: status >= 200 && status < 300,
          status,
          json: async () => body,
          text: async () => JSON.stringify(body),
        };
      }
    }
    throw new Error(`Unmocked fetch: ${opts.method ?? 'GET'} ${url}`);
  };
  return {
    calls,
    restore: () => { globalThis.fetch = original; },
  };
}

export function makeSpineSpy({ sendThrows = false, broadcastThrows = false } = {}) {
  // Unified view: `sends` captures every outgoing OTM regardless of whether it
  // was emitted via spine.send() (directed) or spine.broadcast() (wildcard).
  // The real Spine wire only has a single endpoint (`POST /messages`); the
  // broadcast() method on the Cerberus spineProxy is just a convenience that
  // routes through the same send() path. Tests that want to distinguish
  // broadcast from directed can inspect `target_organ` on the captured OTM.
  const sends = [];
  const broadcasts = [];
  return {
    sends,
    broadcasts,
    send: async (msg) => {
      if (sendThrows) throw new Error('spine send failed');
      sends.push(msg);
      if (msg?.target_organ === '*') broadcasts.push(msg);
    },
    broadcast: async (msg) => {
      if (broadcastThrows) throw new Error('spine broadcast failed');
      sends.push(msg);
      broadcasts.push(msg);
    },
  };
}

export function buildCerberusApp(overrides = {}) {
  const logger = createMemoryLogger();
  const credentialStore = createCredentialStore({
    keychainService: CONFIG.keychainService,
    registeredNames: CONFIG.registeredCredentials,
    logger,
    readFromKeychain: overrides.readFromKeychain ?? (() => 'CV-FIXTURE-SECRET-xyz789'),
  });
  credentialStore.load();

  const validator = overrides.validator ?? createTokenValidator({ config: CONFIG });
  const executors = overrides.executors ?? createWriteExecutors({ config: CONFIG, logger });
  const denialCounter = createDenialCounter();
  const executionStats = createExecutionStats();
  const auditWriter = createAuditWriter({ config: CONFIG, logger });
  const spine = overrides.spine ?? makeSpineSpy();
  const denialBroadcaster = createDenialBroadcaster({ spine, logger });

  const executionEngine = createExecutionEngine({
    config: CONFIG,
    validator,
    credentialStore,
    executors,
    spine,
    logger,
    denialCounter,
    denialBroadcaster,
    executionStats,
    auditWriter,
  });

  const app = express();
  app.use(express.json());
  app.use(createExecuteRoutes({ executionEngine }));

  return {
    app,
    logger,
    credentialStore,
    validator,
    executors,
    denialCounter,
    executionStats,
    auditWriter,
    spine,
    executionEngine,
  };
}

export function startServer(app) {
  return new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

export function postExecute(server, body) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = JSON.stringify(body ?? {});
    const opts = {
      hostname: '127.0.0.1',
      port: addr.port,
      path: '/execute',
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

/**
 * Default Graph fetch scenario map: happy path. Returns a fresh token concept
 * on GET, succeeds on markSpent, succeeds on concept writes, succeeds on
 * audit writes. Individual CV tests override specific handlers.
 */
export function defaultGraphScenarios(opts = {}) {
  const tokenConcept = opts.tokenConcept ?? freshTokenConcept();
  const state = {
    spent: false,
    tokenConcept,
    writes: [],
  };
  return {
    state,
    scenarios: {
      '/adapter/checkSpent': () => ({ status: 200, body: { spent: state.spent } }),
      '/adapter/markSpent': () => {
        state.spent = true;
        return { status: 200, body: { status: 'spent' } };
      },
      // The concept GET is used by getTokenConcept AND by the spent-check fallback.
      // Respond with the token concept regardless of URN — CV tests use one fixture URN at a time.
      '/concepts/': (url, reqOpts) => {
        if (reqOpts.method === 'GET' || !reqOpts.method) {
          return { status: 200, body: { data: { ...tokenConcept, spent: state.spent } } };
        }
        if (reqOpts.method === 'PATCH') {
          state.spent = true;
          return { status: 200, body: { ok: true } };
        }
        return null;
      },
      '/concepts': (url, reqOpts) => {
        // Bare /concepts endpoint — used by audit writes and by the write executor
        if (reqOpts.method === 'POST') {
          state.writes.push({
            headers: reqOpts.headers,
            body: reqOpts.body ? JSON.parse(reqOpts.body) : null,
          });
          return { status: 200, body: { urn: 'urn:llm-ops:ok', status: 'created' } };
        }
        return null;
      },
    },
  };
}
