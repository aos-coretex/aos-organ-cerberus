/**
 * Denial Counter — running counts of denials by reason and category.
 *
 * Exposed via GET /introspect so operators can observe denial patterns
 * without tailing logs. The counter is in-memory and resets with the
 * process — persistent audit lives in Graph (relay c0m-5).
 *
 * Unknown reasons are still counted (bucketed as category 'unknown') so
 * an operator can spot a leak if the assertKnownReason guardrail is ever
 * bypassed. The guardrail runs in denied() upstream — by the time record()
 * is called, the reason has already been asserted known.
 */

import { DENIAL_CATEGORY } from './denial-reasons.js';

export function createDenialCounter() {
  const byReason = new Map();
  const byCategory = new Map();
  let total = 0;
  let firstDenialAt = null;
  let lastDenialAt = null;

  function record(reason) {
    total += 1;
    byReason.set(reason, (byReason.get(reason) ?? 0) + 1);
    const cat = DENIAL_CATEGORY[reason] ?? 'unknown';
    byCategory.set(cat, (byCategory.get(cat) ?? 0) + 1);
    const now = new Date().toISOString();
    if (firstDenialAt === null) firstDenialAt = now;
    lastDenialAt = now;
  }

  function snapshot() {
    const byReasonObj = {};
    for (const [k, v] of byReason.entries()) byReasonObj[k] = v;
    const byCategoryObj = {};
    for (const [k, v] of byCategory.entries()) byCategoryObj[k] = v;
    return {
      total_denials: total,
      by_reason: byReasonObj,
      by_category: byCategoryObj,
      first_denial_at: firstDenialAt,
      last_denial_at: lastDenialAt,
    };
  }

  function reset() {
    byReason.clear();
    byCategory.clear();
    total = 0;
    firstDenialAt = null;
    lastDenialAt = null;
  }

  return { record, snapshot, reset };
}
