/**
 * Audit Query — read-side helper for cerberus_audit concepts.
 *
 * The Graph organ's /query endpoint contract is defined by relay-e3d-5. This
 * client issues the filter shape the relay prompt specifies: "fetch all
 * cerberus_audit concepts where data.execution_id === X, ordered
 * chronologically". If the operational Graph endpoint diverges (e.g. requires
 * a different filter DSL or falls back to a broader fetch), adjust the
 * request body here and emit a PLATFORM-NOTE for follow-up.
 *
 * This module is read-only. It NEVER calls POST/PATCH/PUT/DELETE. Together
 * with audit-writer.js (which only calls POST /concepts), the pair maintains
 * the append-only invariant for the Cerberus audit trail.
 */

/**
 * Fetch all audit records for a given execution_id, ordered by timestamp.
 *
 * @param {string} graphUrl
 * @param {string} executionId
 * @returns {Promise<object[]>} array of audit concept data objects
 * @throws {Error} on non-2xx upstream — caller handles (503 in the route)
 */
export async function getAuditTrailByExecutionId(graphUrl, executionId) {
  const response = await fetch(`${graphUrl}/query`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Organ-Name': 'Cerberus',
    },
    body: JSON.stringify({
      type: 'cerberus_audit',
      where: { 'data.execution_id': executionId },
      order_by: 'created_at',
      limit: 100,
    }),
  });

  if (!response.ok) {
    throw new Error(`audit query failed: ${response.status}`);
  }

  const body = await response.json();
  return (body.rows ?? []).map((row) => row.data);
}
