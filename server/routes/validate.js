/**
 * POST /validate — dry-run token validation.
 *
 * No side effects. No SPENT marking. No execution. Safe to call repeatedly
 * on the same token — verified by test 18 of token-validator.test.js.
 *
 * Status codes:
 *   200 valid:true   — token passed all 6 checks
 *   200 valid:false  — deterministic deny (scope, TTL, SPENT, conditions, ...)
 *   400              — malformed request body
 *   503              — infrastructure error bubbled up (Graph unreachable)
 *
 * Why 200 for deny: returning 403 would conflate "Cerberus denied" with
 * "HTTP auth failure" — the caller needs to inspect the structured reason,
 * not guess from the status code.
 */

import express from 'express';
import { createLogger } from '../../lib/logger.js';

const { log } = createLogger({ organ: 'Cerberus' });

export function createValidateRoutes({ validator }) {
  const router = express.Router();

  router.post('/validate', async (req, res) => {
    const { atm, request } = req.body || {};
    if (!atm || !request) {
      return res.status(400).json({ error: 'atm and request are required' });
    }

    try {
      const result = await validator.validate({ atm, request });
      if (result.valid) {
        log('validate_pass', { token_urn: atm.payload?.token_urn });
        return res.status(200).json({
          valid: true,
          token_urn: result.token?.token_urn ?? atm.payload?.token_urn,
          scope: result.token?.scope ?? null,
        });
      }
      log('validate_deny', { token_urn: atm.payload?.token_urn, reason: result.reason });
      return res.status(200).json({
        valid: false,
        reason: result.reason,
        detail: result.detail,
      });
    } catch (err) {
      log('validate_upstream_error', { error: err.message });
      return res.status(503).json({
        valid: false,
        reason: 'GRAPHHEIGHT_UNREACHABLE',
        error: err.message,
      });
    }
  });

  return router;
}
