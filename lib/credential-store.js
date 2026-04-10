/**
 * Generational credential store — Cerberus Key Monopoly.
 *
 * Loads write credentials from macOS Keychain via `security find-generic-password`
 * and keeps them in-memory inside the Cerberus process. No other organ may hold
 * these values — this module IS the Key Monopoly.
 *
 * Generations exist so credential rotation does not break in-flight executions.
 * When rotate(name) is called, the current generation is marked "retiring" and
 * a new generation is loaded. In-flight executions that already acquired the
 * retiring generation complete with it. Once the retiring generation's refcount
 * drops to 0, it is evicted.
 *
 * Values are never logged, never returned over HTTP, never emitted to Spine.
 * The only place a value leaves this module is the `acquire()` return value,
 * and the caller (execution engine — relay c0m-3) must treat it as sensitive.
 *
 * Keychain shell-out safety:
 *   - execFileSync with array argv (no shell interpolation of `name`)
 *   - stdio: ['ignore', 'pipe', 'pipe'] (no stdin inheritance, stderr captured)
 *   - Non-zero exit → return null, not throw (so load() reports missing without crashing)
 */

import { execFileSync as realExecFileSync } from 'node:child_process';

/**
 * Build a Keychain reader function. Exposed as a named factory so tests can
 * inject a mock execFileSync and assert the argv shape without shell-out.
 *
 * @param {object} opts
 * @param {string} opts.keychainService — `-s <service>` passed to `security`
 * @param {Function} [opts.execFileSync] — override for tests; defaults to node:child_process
 * @returns {(name: string) => string | null}
 */
export function createKeychainReader({ keychainService, execFileSync = realExecFileSync }) {
  return function readFromKeychain(name) {
    try {
      const output = execFileSync('security', [
        'find-generic-password',
        '-s', keychainService,
        '-a', name,
        '-w',
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return output.trim();
    } catch (_err) {
      // Non-zero exit = not found, keychain locked, or permission denied.
      // All of these degrade to "missing" — load() continues, execution DENYs.
      return null;
    }
  };
}

/**
 * Create a generational credential store.
 *
 * @param {object} opts
 * @param {string} opts.keychainService
 * @param {string[]} opts.registeredNames — set of Keychain account names
 * @param {{ log: Function }} [opts.logger] — structured logger (relay c0m-2 logger.js)
 * @param {(name: string) => string | null} [opts.readFromKeychain] — DI for tests
 */
export function createCredentialStore({
  keychainService,
  registeredNames,
  logger,
  readFromKeychain,
}) {
  const reader = readFromKeychain ?? createKeychainReader({ keychainService });

  // Map<name, { current: Generation | null, retiring: Generation | null }>
  // Generation = { generation: number, value: string, loadedAt: string, refcount: number }
  const store = new Map();

  let nextGeneration = 1;

  function load() {
    const inventory = [];
    for (const name of registeredNames) {
      const value = reader(name);
      if (value === null) {
        logger?.log?.('credential_missing', { name });
        store.set(name, { current: null, retiring: null });
        inventory.push({ name, loaded: false });
        continue;
      }
      const generation = nextGeneration++;
      store.set(name, {
        current: { generation, value, loadedAt: new Date().toISOString(), refcount: 0 },
        retiring: null,
      });
      inventory.push({ name, loaded: true, generation });
    }
    logger?.log?.('credentials_loaded', {
      total: registeredNames.length,
      loaded: inventory.filter((x) => x.loaded).length,
      missing: inventory.filter((x) => !x.loaded).length,
    });
    return inventory;
  }

  /**
   * Acquire the current generation's value for a named credential. Increments
   * refcount so that an in-flight rotate() cannot evict this generation while
   * the caller still holds it.
   *
   * @param {string} name
   * @returns {{ generation: number, value: string } | null}
   */
  function acquire(name) {
    const entry = store.get(name);
    if (!entry || !entry.current) return null;
    entry.current.refcount += 1;
    return { generation: entry.current.generation, value: entry.current.value };
  }

  /**
   * Release a previously-acquired generation. If that generation is retiring
   * and its refcount drops to 0, it is evicted.
   *
   * @param {string} name
   * @param {number} generation
   */
  function release(name, generation) {
    const entry = store.get(name);
    if (!entry) return;

    if (entry.current && entry.current.generation === generation) {
      entry.current.refcount = Math.max(0, entry.current.refcount - 1);
      return;
    }
    if (entry.retiring && entry.retiring.generation === generation) {
      entry.retiring.refcount = Math.max(0, entry.retiring.refcount - 1);
      if (entry.retiring.refcount === 0) {
        logger?.log?.('credential_retired', { name, generation });
        entry.retiring = null;
      }
    }
    // If neither matches, the generation was already evicted (e.g., by a
    // rotate-during-rotate). Silent no-op — the caller is holding a stale
    // reference, but that reference has nothing live to release.
  }

  /**
   * Rotate a credential: reload from Keychain, mark the old generation as
   * retiring. If the new value cannot be loaded, the rotation is aborted and
   * the old generation remains current.
   *
   * @param {string} name
   * @returns {{ rotated: boolean, reason?: string, generation?: number }}
   */
  function rotate(name) {
    const entry = store.get(name);
    if (!entry) {
      logger?.log?.('credential_rotate_unknown', { name });
      return { rotated: false, reason: 'unknown_name' };
    }

    const newValue = reader(name);
    if (newValue === null) {
      logger?.log?.('credential_rotate_failed', { name, reason: 'keychain_miss' });
      return { rotated: false, reason: 'keychain_miss' };
    }

    const oldGeneration = entry.current;
    const newGen = {
      generation: nextGeneration++,
      value: newValue,
      loadedAt: new Date().toISOString(),
      refcount: 0,
    };
    entry.current = newGen;

    // Only one retiring slot per name. If a previous retiring generation
    // still has outstanding references, we log loudly — rotate-during-rotate
    // is rare, and holders of the evicted generation will hit a silent no-op
    // on release(). Their copy of the value is a closure in the caller.
    if (entry.retiring && entry.retiring.refcount > 0) {
      logger?.log?.('credential_rotate_evict_with_refs', {
        name,
        generation: entry.retiring.generation,
        refcount: entry.retiring.refcount,
      });
    }

    entry.retiring = oldGeneration;
    if (entry.retiring && entry.retiring.refcount === 0) {
      logger?.log?.('credential_retired', { name, generation: entry.retiring.generation });
      entry.retiring = null;
    }

    logger?.log?.('credential_rotated', { name, new_generation: newGen.generation });
    return { rotated: true, generation: newGen.generation };
  }

  /**
   * Safe introspection — never emits `value`. Suitable for /credentials/status.
   */
  function status() {
    const entries = [];
    for (const [name, entry] of store.entries()) {
      entries.push({
        name,
        loaded: entry.current !== null,
        current_generation: entry.current?.generation ?? null,
        current_loaded_at: entry.current?.loadedAt ?? null,
        current_refcount: entry.current?.refcount ?? 0,
        retiring_generation: entry.retiring?.generation ?? null,
        retiring_refcount: entry.retiring?.refcount ?? 0,
      });
    }
    return {
      total: entries.length,
      loaded: entries.filter((e) => e.loaded).length,
      missing: entries.filter((e) => !e.loaded).length,
      credentials: entries,
    };
  }

  return { load, acquire, release, rotate, status };
}
