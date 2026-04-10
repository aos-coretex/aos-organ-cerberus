import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createCredentialStore } from '../lib/credential-store.js';
import { createMemoryLogger } from '../lib/logger.js';

const REGISTERED = ['graphheight-write', 'radiant-write', 'minder-write', 'missing-one'];

// Fixture values — chosen to be long and distinctive so leak-regression scans
// are unambiguous. These never reach real Keychain.
const FIXTURE_VALUES = {
  'graphheight-write': 'fixture-graphheight-SECRET-0x9a7c3f1e-value',
  'radiant-write':     'fixture-radiant-SECRET-0x4b2d8e6a-value',
  'minder-write':      'fixture-minder-SECRET-0x1f5e9c2b-value',
  // 'missing-one' intentionally absent
};

function makeFakeReader(values = FIXTURE_VALUES) {
  return function readFromKeychain(name) {
    return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : null;
  };
}

function makeStore({ values = FIXTURE_VALUES, registered = REGISTERED } = {}) {
  const logger = createMemoryLogger();
  const store = createCredentialStore({
    keychainService: 'test.cerberus',
    registeredNames: registered,
    logger,
    readFromKeychain: makeFakeReader(values),
  });
  return { store, logger };
}

describe('Credential Store — generational, in-memory', () => {
  it('1. load() loads all registered credentials from the mock Keychain', () => {
    const { store } = makeStore();
    const inventory = store.load();
    const loaded = inventory.filter((x) => x.loaded).map((x) => x.name);
    assert.deepEqual(loaded.sort(), ['graphheight-write', 'minder-write', 'radiant-write']);
  });

  it('2. load() inventory reports correct counts for loaded vs missing', () => {
    const { store } = makeStore();
    store.load();
    const s = store.status();
    assert.equal(s.total, 4);
    assert.equal(s.loaded, 3);
    assert.equal(s.missing, 1);
  });

  it('3. load() marks credentials as missing without throwing', () => {
    const { store } = makeStore();
    assert.doesNotThrow(() => store.load());
    const s = store.status();
    const missing = s.credentials.find((c) => c.name === 'missing-one');
    assert.equal(missing.loaded, false);
    assert.equal(missing.current_generation, null);
  });

  it('4. acquire() returns generation + value for a loaded credential', () => {
    const { store } = makeStore();
    store.load();
    const acq = store.acquire('graphheight-write');
    assert.ok(acq);
    assert.equal(acq.value, FIXTURE_VALUES['graphheight-write']);
    assert.equal(typeof acq.generation, 'number');
  });

  it('5. acquire() returns null for a missing credential', () => {
    const { store } = makeStore();
    store.load();
    assert.equal(store.acquire('missing-one'), null);
    assert.equal(store.acquire('no-such-name'), null);
  });

  it('6. acquire() increments refcount', () => {
    const { store } = makeStore();
    store.load();
    store.acquire('graphheight-write');
    store.acquire('graphheight-write');
    const entry = store.status().credentials.find((c) => c.name === 'graphheight-write');
    assert.equal(entry.current_refcount, 2);
  });

  it('7. release() decrements refcount', () => {
    const { store } = makeStore();
    store.load();
    const acq = store.acquire('graphheight-write');
    store.acquire('graphheight-write');
    store.release('graphheight-write', acq.generation);
    const entry = store.status().credentials.find((c) => c.name === 'graphheight-write');
    assert.equal(entry.current_refcount, 1);
  });

  it('8. release() evicts retiring generation when refcount reaches 0', () => {
    const { store, logger } = makeStore();
    store.load();
    const acqOld = store.acquire('graphheight-write');
    store.rotate('graphheight-write'); // old gen → retiring (refcount 1)
    // Retiring slot should still be occupied
    let entry = store.status().credentials.find((c) => c.name === 'graphheight-write');
    assert.equal(entry.retiring_generation, acqOld.generation);
    assert.equal(entry.retiring_refcount, 1);

    // Release the old gen — retiring slot should evict
    store.release('graphheight-write', acqOld.generation);
    entry = store.status().credentials.find((c) => c.name === 'graphheight-write');
    assert.equal(entry.retiring_generation, null);

    const retired = logger.entries.find((e) => e.event === 'credential_retired' && e.generation === acqOld.generation);
    assert.ok(retired, 'credential_retired event should be logged');
  });

  it('9. rotate() loads a new generation and marks old as retiring (when old has refs)', () => {
    const { store } = makeStore();
    store.load();
    const acqOld = store.acquire('radiant-write');
    const result = store.rotate('radiant-write');
    assert.equal(result.rotated, true);
    assert.ok(result.generation > acqOld.generation);

    const entry = store.status().credentials.find((c) => c.name === 'radiant-write');
    assert.equal(entry.current_generation, result.generation);
    assert.equal(entry.retiring_generation, acqOld.generation);
  });

  it('10. rotate() on an unknown name returns {rotated:false, reason:unknown_name}', () => {
    const { store } = makeStore();
    store.load();
    const result = store.rotate('not-registered');
    assert.deepEqual(result, { rotated: false, reason: 'unknown_name' });
  });

  it('11. rotate() Keychain miss returns {rotated:false, reason:keychain_miss} and leaves current intact', () => {
    // Create a store where a credential disappears from Keychain after initial load
    const values = { ...FIXTURE_VALUES };
    let hide = false;
    const reader = (name) => {
      if (hide && name === 'graphheight-write') return null;
      return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : null;
    };
    const logger = createMemoryLogger();
    const store = createCredentialStore({
      keychainService: 'test.cerberus',
      registeredNames: REGISTERED,
      logger,
      readFromKeychain: reader,
    });
    store.load();
    const acqBefore = store.acquire('graphheight-write');
    hide = true;
    const result = store.rotate('graphheight-write');
    assert.equal(result.rotated, false);
    assert.equal(result.reason, 'keychain_miss');

    // Old generation is still current
    const entry = store.status().credentials.find((c) => c.name === 'graphheight-write');
    assert.equal(entry.current_generation, acqBefore.generation);
    assert.equal(entry.retiring_generation, null);
  });

  it('12. Rotation coexistence: in-flight holder sees old gen, new acquire sees new gen', () => {
    const { store } = makeStore();
    store.load();
    const acqOld = store.acquire('minder-write');
    const result = store.rotate('minder-write');
    assert.equal(result.rotated, true);

    // New acquire returns the new generation with a different (new) value.
    // Because the fake reader returns the same FIXTURE_VALUES map, the
    // "value" itself is unchanged; only the generation increments. The
    // invariant we care about is generation coexistence — the old holder
    // still owns its generation number, and the new acquire reports the
    // new generation number.
    const acqNew = store.acquire('minder-write');
    assert.notEqual(acqOld.generation, acqNew.generation, 'generations must differ');
    assert.equal(acqNew.generation, result.generation);
    assert.ok(acqOld.generation < acqNew.generation);

    // Both holders must be releasable without error
    assert.doesNotThrow(() => store.release('minder-write', acqOld.generation));
    assert.doesNotThrow(() => store.release('minder-write', acqNew.generation));
  });

  it('13. CRITICAL — status() contains no credential values', () => {
    const { store } = makeStore();
    store.load();
    store.acquire('graphheight-write');
    const serialized = JSON.stringify(store.status());
    for (const [name, value] of Object.entries(FIXTURE_VALUES)) {
      assert.equal(
        serialized.includes(value),
        false,
        `status() leaked value for ${name}: found substring ${value}`,
      );
    }
    // Sanity: names are present (status is non-trivial)
    assert.match(serialized, /graphheight-write/);
  });

  it('14. Rotate-during-rotate logs credential_rotate_evict_with_refs when refs exist on retiring', () => {
    const { store, logger } = makeStore();
    store.load();
    // Step 1: acquire and rotate — old gen goes to retiring with refcount 1
    store.acquire('radiant-write');
    store.rotate('radiant-write');
    // Step 2: rotate again — the previous retiring gen still has refs
    store.rotate('radiant-write');

    const evictLog = logger.entries.find((e) => e.event === 'credential_rotate_evict_with_refs');
    assert.ok(evictLog, 'credential_rotate_evict_with_refs must be logged');
    assert.equal(evictLog.name, 'radiant-write');
    assert.equal(evictLog.refcount, 1);
  });

  it('15. No credential values appear in logger entries at any point', () => {
    const { store, logger } = makeStore();
    store.load();
    store.acquire('graphheight-write');
    store.rotate('graphheight-write');
    store.release('graphheight-write', 1);

    const serialized = JSON.stringify(logger.entries);
    for (const value of Object.values(FIXTURE_VALUES)) {
      assert.equal(
        serialized.includes(value),
        false,
        `logger captured a credential value: ${value}`,
      );
    }
  });
});
