/**
 * POST /execute — Cerberus's primary execution endpoint.
 *
 * Consumes an ATM + execution request, runs the full SPENT-on-commencement
 * execution pipeline, and returns the structured result.
 *
 * HTTP status mapping:
 *   200 — status:'executed'           Write landed successfully. Safe outcome.
 *   202 — status:'execution_failed'   SPENT was marked, write failed, rollforward
 *                                     OTM emitted to Nomos. Caller must NOT retry
 *                                     with the same token (it is SPENT). Nomos may
 *                                     issue a replacement.
 *   403 — status:'denied'             Cerberus refused before SPENT. Token untouched.
 *                                     Caller can retry with a new token.
 *   400 — malformed body
 *
 * The 202 response is the critical case for operational correctness: it tells
 * the caller "we committed the token but the write didn't land" so that the
 * caller watches the rollforward loop rather than retrying with a SPENT token.
 */

import express from 'express';

export function createExecuteRoutes({ executionEngine }) {
  const router = express.Router();

  router.post('/execute', async (req, res) => {
    const { atm, request } = req.body || {};
    if (!atm || !request) {
      return res.status(400).json({ error: 'atm and request are required' });
    }

    const result = await executionEngine.execute({ atm, request });

    let httpStatus = 200;
    if (result.status === 'denied') httpStatus = 403;
    if (result.status === 'execution_failed') httpStatus = 202;

    res.status(httpStatus).json(result);
  });

  return router;
}
