/**
 * Cerberus boot-integration tests — Nomos-style component assembly.
 *
 * These tests do NOT call createOrgan() (which would require a live Spine +
 * Graph mock). Instead they verify that every component the boot file wires
 * can be instantiated independently, that the Express assembly works, and
 * that the healthCheck / introspectCheck callbacks return the expected
 * shapes. The full end-to-end boot is exercised by the CV tests in relay
 * c0m-7 and the manual smoke test in the relay's Verification section.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import config from '../server/config.js';
import { createTokenValidator } from '../lib/token-validator.js';
import { createCredentialStore } from '../lib/credential-store.js';
import { createWriteExecutors } from '../lib/write-executors.js';
import { createExecutionEngine } from '../lib/execution-engine.js';
import { createDenialCounter } from '../lib/denial-counter.js';
import { createDenialBroadcaster } from '../lib/denial-broadcaster.js';
import { createExecutionStats } from '../lib/execution-stats.js';
import { createAuditWriter } from '../lib/audit-writer.js';
import { createRotationHandler } from '../handlers/credential-rotation.js';
import { createAtmHandler } from '../handlers/atm-handler.js';
import { createSpineCommandHandler } from '../handlers/spine-commands.js';
import { createValidateRoutes } from '../server/routes/validate.js';
import { createCredentialRoutes } from '../server/routes/credentials.js';
import { createExecuteRoutes } from '../server/routes/execute.js';
import { createExecutionsRoutes } from '../server/routes/executions.js';
import { createMemoryLogger } from '../lib/logger.js';

function buildComponents({ graphReachable = true, readFromKeychain } = {}) {
  const logger = createMemoryLogger();
  const credentialStore = createCredentialStore({
    keychainService: 'com.coretex.cerberus.test',
    registeredNames: ['graphheight-write'],
    logger,
    readFromKeychain: readFromKeychain ?? (() => 'fake-secret-value'),
  });
  const inventory = credentialStore.load();

  const validator = createTokenValidator({ config });
  const executors = createWriteExecutors({ config, logger });
  const denialCounter = createDenialCounter();
  const executionStats = createExecutionStats();
  const auditWriter = createAuditWriter({ config, logger });

  let spineRef = null;
  const spineProxy = {
    send: async (msg) => (spineRef ? spineRef.send(msg) : { delivered: false }),
    broadcast: async (msg) => (spineRef ? spineRef.send(msg) : { delivered: false }),
  };
  const denialBroadcaster = createDenialBroadcaster({ spine: spineProxy, logger });
  const executionEngine = createExecutionEngine({
    config,
    validator,
    credentialStore,
    executors,
    spine: spineProxy,
    logger,
    denialCounter,
    denialBroadcaster,
    executionStats,
    auditWriter,
  });
  const rotationHandler = createRotationHandler({ credentialStore, auditWriter, logger });
  const atmHandler = createAtmHandler({ executionEngine, logger });
  const spineCommandHandler = createSpineCommandHandler({ atmHandler, rotationHandler, logger });

  const healthCheck = async () => ({
    status: graphReachable ? 'ok' : 'degraded',
    graphheight_reachable: graphReachable,
    credentials_loaded: inventory.filter((c) => c.loaded).length,
    credentials_missing: inventory.filter((c) => !c.loaded).length,
    degraded_reason: graphReachable ? null : 'graph_unreachable_at_boot',
  });

  const introspectCheck = async () => ({
    denials: denialCounter.snapshot(),
    executions: executionStats.snapshot(),
    credentials: credentialStore.status(),
  });

  return {
    logger, config, inventory, credentialStore, validator, executors, denialCounter,
    executionStats, auditWriter, denialBroadcaster, executionEngine, rotationHandler,
    atmHandler, spineCommandHandler, healthCheck, introspectCheck,
  };
}

describe('Cerberus Server Boot — component assembly', () => {
  it('1. Config loads with expected defaults', () => {
    assert.equal(config.name, 'Cerberus');
    assert.equal(config.port, 4023);
    assert.equal(config.binding, '127.0.0.1');
    assert.ok(config.spineUrl);
    assert.ok(config.graphUrl);
    assert.ok(config.keychainService);
    assert.equal(config.requiredAtmSourceOrgan, 'Thalamus');
    assert.ok(Array.isArray(config.registeredCredentials));
  });

  it('2. Graph reachable → healthCheck returns status:ok and degraded_reason:null', async () => {
    const { healthCheck } = buildComponents({ graphReachable: true });
    const health = await healthCheck();
    assert.equal(health.status, 'ok');
    assert.equal(health.graphheight_reachable, true);
    assert.equal(health.degraded_reason, null);
  });

  it('3. Graph unreachable → healthCheck returns status:degraded with graph_unreachable_at_boot reason', async () => {
    const { healthCheck } = buildComponents({ graphReachable: false });
    const health = await healthCheck();
    assert.equal(health.status, 'degraded');
    assert.equal(health.graphheight_reachable, false);
    assert.equal(health.degraded_reason, 'graph_unreachable_at_boot');
  });

  it('4. All credentials loaded → credentials_loaded matches registered count, missing=0', async () => {
    const { healthCheck } = buildComponents();
    const health = await healthCheck();
    assert.equal(health.credentials_loaded, 1);
    assert.equal(health.credentials_missing, 0);
  });

  it('5. Some credentials missing → still boots, credentials_missing > 0', async () => {
    const { healthCheck } = buildComponents({
      // Simulate Keychain miss for all registered names.
      readFromKeychain: () => null,
    });
    const health = await healthCheck();
    assert.equal(health.credentials_loaded, 0);
    assert.ok(health.credentials_missing > 0);
  });

  it('6. All HTTP routes mount on a fresh Express app without error', () => {
    const {
      validator, credentialStore, executionEngine,
    } = buildComponents();
    const app = express();
    app.use(express.json());
    assert.doesNotThrow(() => {
      app.use(createValidateRoutes({ validator }));
      app.use(createCredentialRoutes({ credentialStore }));
      app.use(createExecuteRoutes({ executionEngine }));
      app.use(createExecutionsRoutes({ config }));
    });
  });

  it('7. introspectCheck returns denials + executions + credentials sections', async () => {
    const { introspectCheck } = buildComponents();
    const snap = await introspectCheck();
    assert.ok(snap.denials);
    assert.ok(snap.executions);
    assert.ok(snap.credentials);
    assert.equal(typeof snap.denials.total_denials, 'number');
    assert.equal(typeof snap.executions.total_attempted, 'number');
    assert.equal(typeof snap.credentials.total, 'number');
  });

  it('8. Spine command handler is wired — dispatches ATM to engine', async () => {
    const { spineCommandHandler, executionEngine } = buildComponents();
    // The engine's full pipeline is not in scope here — we only verify that
    // dispatcher → atmHandler → engine is reachable. We don't provide a valid
    // Graph, so the engine will deny; we only assert the dispatch happened.
    const originalExecute = executionEngine.execute;
    let dispatchedAtm = null;
    executionEngine.execute = async ({ atm, request }) => {
      dispatchedAtm = atm;
      return { execution_id: 'urn:llm-ops:execution:test', status: 'denied', reason: 'TOKEN_SPENT' };
    };
    try {
      await spineCommandHandler.handle({
        type: 'ATM',
        source_organ: 'Thalamus',
        message_id: 'urn:llm-ops:atm:boot-test',
        payload: {
          token_urn: 'urn:graphheight:authorization_token:t',
          execution_request: {
            action_type: 'graph_concept_upsert',
            targets: ['urn:t:a'],
            credential_name: 'graphheight-write',
            payload: {},
            conditionState: {},
          },
        },
      });
      assert.ok(dispatchedAtm, 'engine was not called');
      assert.equal(dispatchedAtm.source_organ, 'Thalamus');
    } finally {
      executionEngine.execute = originalExecute;
    }
  });
});
