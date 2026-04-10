/**
 * GET /introspect — Cerberus operator-facing diagnostics.
 *
 * Reports counters for denials, credentials, and executions. All counters are
 * in-memory and reset on process restart. Persistent audit lives in Graph
 * (relay c0m-5). /health is built separately in relay c0m-6.
 *
 * The payload shape is intentionally flat and stable — dashboards and
 * alerting rules read these fields directly. Any change here is a breaking
 * change for downstream consumers.
 */

import express from 'express';

export function createIntrospectRoutes({ denialCounter, credentialStore, executionStats }) {
  const router = express.Router();

  router.get('/introspect', (_req, res) => {
    const credStatus = credentialStore.status();
    res.json({
      denials: denialCounter.snapshot(),
      credentials: {
        total: credStatus.total,
        loaded: credStatus.loaded,
        missing: credStatus.missing,
      },
      executions: executionStats.snapshot(),
    });
  });

  return router;
}
