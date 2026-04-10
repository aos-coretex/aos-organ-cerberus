/**
 * Execution Stats — thin counters for GET /introspect.
 *
 * Execution totals are derived: total_denied = total_attempted - total_executed
 * - total_rolled_forward. Keeping the derivation in snapshot() prevents the
 * three counters from drifting out of sync.
 *
 * Like the denial counter, this is in-memory and resets with the process.
 * Authoritative audit lives in Graph (relay c0m-5).
 */

export function createExecutionStats() {
  let totalAttempted = 0;
  let totalExecuted = 0;
  let totalRolledForward = 0;
  let lastExecutionAt = null;

  function recordAttempt() {
    totalAttempted += 1;
    lastExecutionAt = new Date().toISOString();
  }
  function recordExecuted() {
    totalExecuted += 1;
  }
  function recordRolledForward() {
    totalRolledForward += 1;
  }

  function snapshot() {
    const denied = totalAttempted - totalExecuted - totalRolledForward;
    const denialRate = totalAttempted === 0 ? 0 : denied / totalAttempted;
    return {
      total_attempted: totalAttempted,
      total_executed: totalExecuted,
      total_rolled_forward: totalRolledForward,
      total_denied: denied,
      denial_rate: Number(denialRate.toFixed(4)),
      last_execution_at: lastExecutionAt,
    };
  }

  function reset() {
    totalAttempted = 0;
    totalExecuted = 0;
    totalRolledForward = 0;
    lastExecutionAt = null;
  }

  return { recordAttempt, recordExecuted, recordRolledForward, snapshot, reset };
}
