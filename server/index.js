/**
 * Cerberus organ (#210) — Execution Gateway boot sequence.
 *
 * Pre-boot initialization:
 *   1. Create structured logger
 *   2. Load credentials from Keychain (Key Monopoly — relay c0m-2)
 *   3. Probe Graph for reachability — determines degraded vs normal start
 *   4. Wire validator, execution pipeline, denial taxonomy, audit writer
 *   5. Defer Spine binding via spineProxy (resolved in onStartup)
 *
 * Boot (createOrgan):
 *   - Mount HTTP routes: /validate, /credentials/status, /execute, /executions/:id
 *     (/health and /introspect come from the shared lib)
 *   - onMessage — dispatch ATM + credential_rotation_notification OTM
 *   - onBroadcast — act on credential_rotation_notification broadcasts
 *   - subscriptions — credential_rotation_notification
 *   - healthCheck — degraded flag + credential inventory
 *   - introspectCheck — denial counters + execution stats + credential status
 *   - onStartup — capture the spine client for the execution engine / broadcaster
 *
 * Degraded-mode invariant (per relay c0m-6): if Graph is not reachable at
 * boot, Cerberus still starts. Executions still route through the engine;
 * they deny with GRAPHHEIGHT_UNREACHABLE because the first Graph call fails.
 * Health reports status: degraded. Operators can still hit /health,
 * /credentials/status, and /introspect to diagnose.
 */

import { createOrgan } from '@coretex/organ-boot';
import config from './config.js';

// Relay 1 — validator
import { createTokenValidator } from '../lib/token-validator.js';

// Relay 2 — credentials
import { createCredentialStore } from '../lib/credential-store.js';
import { createRotationHandler } from '../handlers/credential-rotation.js';
import { createLogger } from '../lib/logger.js';

// Relay 3 — execution
import { createWriteExecutors } from '../lib/write-executors.js';
import { createExecutionEngine } from '../lib/execution-engine.js';

// Relay 4 — denial taxonomy + metrics
import { createDenialCounter } from '../lib/denial-counter.js';
import { createDenialBroadcaster } from '../lib/denial-broadcaster.js';
import { createExecutionStats } from '../lib/execution-stats.js';

// Relay 5 — audit writer
import { createAuditWriter } from '../lib/audit-writer.js';

// Routes (relays 1, 2, 3, 5)
import { createValidateRoutes } from './routes/validate.js';
import { createCredentialRoutes } from './routes/credentials.js';
import { createExecuteRoutes } from './routes/execute.js';
import { createExecutionsRoutes } from './routes/executions.js';

// Spine handlers (this relay)
import { createAtmHandler } from '../handlers/atm-handler.js';
import { createSpineCommandHandler } from '../handlers/spine-commands.js';

const { log } = createLogger({ organ: 'Cerberus' });
const logger = { log };

// --- Pre-boot: Initialize components (deterministic order) ---

// 1. Credential store — load from Keychain
const credentialStore = createCredentialStore({
  keychainService: config.keychainService,
  registeredNames: config.registeredCredentials,
  logger,
});
let credentialInventory = [];
try {
  const loadResult = await credentialStore.load();
  credentialInventory = Array.isArray(loadResult) ? loadResult : credentialStore.status().credentials;
} catch (err) {
  log('credential_load_failed', { error: err.message });
  credentialInventory = credentialStore.status().credentials;
}

// 2. Graph reachability probe — soft check, determines degraded vs normal start.
// This is a one-time HTTP ping at boot. Per-execution Graph reachability is
// handled by the adapter itself (checkSpent / markSpent throw on failure,
// which collapses to GRAPHHEIGHT_UNREACHABLE denials).
let graphReachable = false;
try {
  const graphHealth = await fetch(`${config.graphUrl}/health`);
  graphReachable = graphHealth.ok;
  log('graph_check', { reachable: graphReachable });
} catch (err) {
  log('graph_unreachable', {
    error: err.message,
    message: 'Starting in DEGRADED mode — executions will deny with GRAPHHEIGHT_UNREACHABLE',
  });
}

// 3. Execution pipeline (relays 1, 3, 4, 5)
const validator = createTokenValidator({ config });
const executors = createWriteExecutors({ config, logger });
const denialCounter = createDenialCounter();
const executionStats = createExecutionStats();
const auditWriter = createAuditWriter({ config, logger });

// 4. Spine proxy — defers resolution until onStartup hands us the real client.
// The organ-shared-lib's spine client has a `send` method that routes by
// target_organ; 'broadcast' is just send() with target_organ:'*'. The proxy
// exposes both names so relay-3 (execution-engine) and relay-4 (denial-
// broadcaster) code paths can remain unchanged. Before onStartup, calls
// resolve to a no-op — safe because HTTP routes accept connections only
// after createOrgan has started the live loop, which happens before the
// HTTP server is finished booting in lockstep with onStartup in practice.
let spineRef = null;
const spineProxy = {
  send: async (envelope) => {
    if (!spineRef) {
      log('spine_send_before_boot', { target_organ: envelope?.target_organ ?? null });
      return { delivered: false, reason: 'spine_not_connected' };
    }
    return spineRef.send(envelope);
  },
  broadcast: async (envelope) => {
    if (!spineRef) {
      log('spine_broadcast_before_boot', { event_type: envelope?.payload?.event_type ?? null });
      return { delivered: false, reason: 'spine_not_connected' };
    }
    return spineRef.send(envelope);
  },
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

// 5. Rotation handler (relay c0m-2 + c0m-5 audit wiring)
const rotationHandler = createRotationHandler({ credentialStore, auditWriter, logger });

// 6. Spine ingress handlers (this relay)
const atmHandler = createAtmHandler({ executionEngine, logger });
const spineCommandHandler = createSpineCommandHandler({ atmHandler, rotationHandler, logger });

// --- Boot the organ ---

const organ = await createOrgan({
  name: config.name,
  port: config.port,
  binding: config.binding,
  spineUrl: config.spineUrl,

  dependencies: ['Spine'],

  routes: (app) => {
    app.use(createValidateRoutes({ validator }));
    app.use(createCredentialRoutes({ credentialStore }));
    app.use(createExecuteRoutes({ executionEngine }));
    app.use(createExecutionsRoutes({ config }));
  },

  onMessage: async (envelope) => spineCommandHandler.handle(envelope),

  onBroadcast: async (envelope) => {
    if (envelope?.payload?.event_type === 'credential_rotation_notification') {
      await rotationHandler(envelope.payload);
    }
  },

  subscriptions: [
    { event_type: 'credential_rotation_notification' },
  ],

  healthCheck: async () => ({
    status: graphReachable ? 'ok' : 'degraded',
    graphheight_reachable: graphReachable,
    credentials_loaded: credentialInventory.filter((c) => c.loaded).length,
    credentials_missing: credentialInventory.filter((c) => !c.loaded).length,
    degraded_reason: graphReachable ? null : 'graph_unreachable_at_boot',
  }),

  introspectCheck: async () => ({
    denials: denialCounter.snapshot(),
    executions: executionStats.snapshot(),
    credentials: credentialStore.status(),
  }),

  onStartup: async ({ spine }) => {
    spineRef = spine;
    log('cerberus_spine_connected', { spine_url: config.spineUrl });
  },

  onShutdown: async () => {
    log('cerberus_shutting_down', {
      total_denials: denialCounter.snapshot().total_denials,
      total_executed: executionStats.snapshot().total_executed,
    });
  },
});

log('cerberus_boot_complete', {
  port: config.port,
  graphheight_reachable: graphReachable,
  credentials_loaded: credentialInventory.filter((c) => c.loaded).length,
  credentials_missing: credentialInventory.filter((c) => !c.loaded).length,
  mode: graphReachable ? 'normal' : 'degraded',
});

export { organ };
