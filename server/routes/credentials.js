/**
 * GET /credentials/status — credential inventory for Vigil and diagnostics.
 *
 * Response contains names, load flags, generation numbers, refcounts, and
 * rotation timestamps — NEVER credential values. This invariant is enforced
 * by the credential store's `status()` method, which builds the response
 * object without ever touching `value`. The test suite scans the serialized
 * response body against fixture values to catch any regression that would
 * leak credentials here.
 */

import express from 'express';

export function createCredentialRoutes({ credentialStore }) {
  const router = express.Router();

  router.get('/credentials/status', (_req, res) => {
    res.json(credentialStore.status());
  });

  return router;
}
