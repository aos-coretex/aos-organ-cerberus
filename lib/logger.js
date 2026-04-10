/**
 * Structured JSON logger for Cerberus.
 *
 * Shared across all organ modules — graph-adapter, credential-store,
 * routes, handlers. Every log entry is a single-line JSON object on stdout
 * so Lobe and downstream event consumers can parse events without ambiguity.
 *
 * Convention: { timestamp, organ, event, ...data }
 *   - `event` is a short snake_case verb (e.g. credential_rotated, spent_check)
 *   - `data` fields are safe-to-log identifiers — NEVER credential values,
 *     NEVER full token concepts with sensitive metadata
 *
 * Relay c0m-2 introduces this module. Relays c0m-3/4/5 extend its event
 * vocabulary but the shape does not change.
 */

export function createLogger({ organ = 'Cerberus', out = process.stdout } = {}) {
  function log(event, data = {}) {
    // Spread data FIRST so the canonical timestamp/organ/event fields
    // always win over accidental key collisions in the data payload.
    const entry = { ...data, timestamp: new Date().toISOString(), organ, event };
    out.write(JSON.stringify(entry) + '\n');
  }
  return { log };
}

/**
 * In-memory logger for tests. Captures entries instead of writing to stdout.
 * Exposed here (rather than duplicated per test file) because several test
 * suites need to inspect logged events for secrets-leakage regressions.
 */
export function createMemoryLogger({ organ = 'Cerberus' } = {}) {
  const entries = [];
  function log(event, data = {}) {
    entries.push({ ...data, timestamp: new Date().toISOString(), organ, event });
  }
  return { log, entries };
}
