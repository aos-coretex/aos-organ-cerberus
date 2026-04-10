/**
 * GET /executions/:id — Cerberus execution audit trail retrieval.
 *
 * Returns the full chronological audit trail for a given execution_id. The
 * trail is an array of cerberus_audit concepts' data objects (execution_attempt,
 * execution_denied | execution_committed + execution_completed | execution_rolled_forward).
 *
 * Status mapping:
 *   200 — at least one audit record found for the execution_id
 *   404 — no audit records (unknown execution_id, or audit not yet landed)
 *   503 — Graph audit query failed (caller must retry)
 */

import express from 'express';
import { getAuditTrailByExecutionId } from '../../lib/audit-query.js';

export function createExecutionsRoutes({ config }) {
  const router = express.Router();

  router.get('/executions/:id', async (req, res) => {
    const executionId = decodeURIComponent(req.params.id);
    try {
      const trail = await getAuditTrailByExecutionId(config.graphUrl, executionId);
      if (trail.length === 0) {
        return res.status(404).json({
          error: 'No audit records for execution_id',
          execution_id: executionId,
        });
      }
      res.json({ execution_id: executionId, trail });
    } catch (err) {
      res.status(503).json({ error: 'audit query failed', detail: err.message });
    }
  });

  return router;
}
