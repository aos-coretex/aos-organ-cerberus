# Cerberus Organ (#210)

## Identity

- **Organ:** Cerberus (Execution Gateway)
- **Number:** 210
- **Profile:** Deterministic
- **Artifact:** logic (state external — execution audit persisted in Graph)
- **DIO Node:** G (Governance — Enforcer)
- **Ports:** 4023 (AOS) / 3923 (SAAS)
- **Binding:** 127.0.0.1

## Zero-LLM Statement

Cerberus is pure deterministic code. No LLM client, no agent directories, no probabilistic modules. No `@anthropic-ai/*`, no `llm-client`, no model names anywhere in the codebase. This is an architectural invariant — enforced by the absence of an `llm` config section and verified in tests.

## Dependencies

| Organ | AOS Port | Purpose |
|---|---|---|
| Spine | 4000 | Message bus (WebSocket + HTTP) |
| Graph | 4020 | Token concept retrieval, SPENT state (blockchain stub → concept fallback), audit writes |
| Nomos | 4022 | Indirect — mints tokens Cerberus consumes (via Thalamus routing) |
| Thalamus | 4041 | Indirect — routes ATMs from Nomos to Cerberus; `source_organ` precondition on every ATM |

Cerberus never calls Nomos or Thalamus directly. The only outbound HTTP dependency is Graph.

## Key Invariants

- **Default = DENY.** Every branch of the validation pipeline defaults to DENY on failure, ambiguity, or exception. No fallback, no override, no manual bypass.
- **Key Monopoly.** Only Cerberus holds write credentials from the secrets store. Structural — not convention.
- **SPENT-on-commencement with roll-forward** (RFI-1 Q1, Option C). Cerberus marks SPENT before executing. If execution fails, it emits a `token_execution_failed` OTM. Nomos may mint a replacement token tied to the original AP. Wired in relay c0m-3.
- **Audit writes + SPENT marking are infrastructure exemptions** from ATM governance. No ATM required for Cerberus's own SPENT markings or execution audit entries. Prevents infinite regress. (RFI-1 Q3b, Option A.)
- **`source_organ === 'Thalamus'`** is the precondition on every incoming ATM. Enforced before any cycles are spent on token validation.
- **Short-circuit fail-closed.** The 6-step validation pipeline halts at the first failure — no later checks run. Prevents leaking work on tokens that will be denied.

## Architecture Summary

| Relay | Scope |
|---|---|
| **c0m-1** | Project scaffold + 6-step token validation pipeline + Graph adapter (with blockchain→concept fallback) + signature verification stub |
| c0m-2 | Keychain-backed credential store + rotation notification handler |
| c0m-3 | Execution engine + SPENT-on-commencement + roll-forward OTM on failure |
| c0m-4 | Fail-closed taxonomy formalization + denial metrics |
| c0m-5 | Append-only execution audit (Graph concepts, infrastructure exemption) |
| c0m-6 | Spine integration — createOrgan boot, ATM consumer, OTM producer, LaunchAgent |
| c0m-7 | Continuous Verification tests — 8 Vigil categories |

## 6-Step Validation Pipeline (relay c0m-1)

Precondition: `atm.source_organ === 'Thalamus'` → otherwise DENY (SOURCE_ORGAN_INVALID).

1. **Token URN exists in Graph** — `getTokenConcept(tokenUrn)` → DENY (TOKEN_NOT_FOUND) on null
2. **Not SPENT** — `checkSpent(tokenUrn)` → DENY (TOKEN_SPENT). Primary path: blockchain; interim fallback: read `spent` on the authorization_token concept
3. **Signature valid** — `verifySignature(tokenConcept)` → interim stub always returns `true`. Contract boundary preserved for Graphheight 411 swap
4. **TTL not expired** — `issued_at + ttl_seconds ≤ now` → DENY (TOKEN_EXPIRED) on expiry or malformed TTL
5. **Scope matches** — every requested target ∈ `token.scope.targets` AND requested `action_type` ∈ `token.scope.action_types` → DENY (TOKEN_SCOPE_MISMATCH_TARGETS / _ACTIONS)
6. **Conditions satisfied** — every condition name in `token.scope.conditions` must appear as `true` in `request.conditionState` → DENY (CONDITIONS_NOT_MET)

Any infrastructure error (Graph unreachable, non-2xx non-501 HTTP) collapses to DENY (GRAPHHEIGHT_UNREACHABLE).

## Key Modules

- `@coretex/organ-boot` — boot factory, Spine client, health/introspect, live loop (not wired until relay c0m-6)
- `lib/logger.js` — shared structured JSON logger. `createLogger()` for stdout, `createMemoryLogger()` for tests. Canonical fields (`timestamp`, `organ`, `event`) always win over spread data
- `lib/graph-adapter.js` — Graph organ HTTP adapter. `checkSpent`, `getTokenConcept`, `markSpent` (all with blockchain→concept fallback)
- `lib/signature-verifier.js` — interim stub; always returns `valid: true`. Swapped when Graphheight 411 signing keys are operational
- `lib/token-validator.js` — 6-step validation pipeline, `DENIAL` taxonomy, factory `createTokenValidator({ config })`
- `lib/credential-store.js` — generational in-memory store backed by macOS Keychain. `createKeychainReader` (DI-friendly) + `createCredentialStore`. Key Monopoly
- `lib/write-executors.js` — action_type → executor dispatcher. Interim: `graph_concept_upsert` only. Bearer credential + `X-Organ-Name: Cerberus`. `has()`/`execute()` API
- `lib/roll-forward.js` — OTM composers: `composeRollForwardOtm` (directed Nomos) + `composeExecutionCompletedOtm` (broadcast)
- `lib/execution-engine.js` — the authoritative write path. validate → acquire → has → **SPENT** → execute → broadcast/rollforward → release. SPENT-on-commencement with roll-forward OTM on failure (RFI-1 Q1 Option C)
- `handlers/credential-rotation.js` — pure dispatcher for rotation notifications. Transport-agnostic; Spine wiring deferred to relay c0m-6
- `config/credential-registry.json` — registered Keychain account names (4 initial). Senate (MP-11) will own long-term
- `server/config.js` — environment-driven configuration. **No `llm` section by design.** Loads `credential-registry.json` at startup
- `server/routes/validate.js` — `POST /validate` dry-run endpoint. No side effects
- `server/routes/credentials.js` — `GET /credentials/status` inventory endpoint. Never exposes values
- `server/routes/execute.js` — `POST /execute` primary execution endpoint. HTTP status mapping: 200 executed, 202 execution_failed (rollforward emitted), 403 denied (pre-SPENT), 400 malformed

## Running

```bash
npm install                    # Install dependencies
npm test                       # Run tests
CERBERUS_PORT=4023 npm start   # Start organ (wired in relay c0m-6; not runnable in relay c0m-1)
```

Relay c0m-1 ships libraries + routes + tests only. `server/index.js` is built in relay c0m-6. Tests are fully executable in this relay.

## Zero Cross-Contamination Rules

- Never reference `ai-kb.db` or `AI-Datastore/`
- Never reference `AOS-software-dev/` paths
- Never use ports 3800-3851 (monolith range)
- Never import from monolith packages
- Never import LLM clients (`@anthropic-ai/sdk`, `llm-client`, model identifiers)

## Conventions

- ES modules (`import`/`export`)
- Node.js built-in test runner (`node:test`, `node:assert/strict`)
- Router factory functions with dependency injection (no `app.locals`)
- Structured JSON logging to stdout
- URN format: `urn:llm-ops:<type>:<identifier>` (consumed; Cerberus does not mint URNs)

## Completed Relays

- **Relay 1 (c0m-1):** Project scaffold + 6-step token validation pipeline + Graph adapter (blockchain→concept fallback) + signature verification stub + `POST /validate` dry-run route. 36 tests.
- **Relay 2 (c0m-2):** Keychain-backed generational credential store (Key Monopoly) + `GET /credentials/status` + rotation dispatcher + shared structured logger + credential registry. Rotation coexistence: in-flight holders keep their generation, new acquires get the new one. Values never logged, never returned over HTTP. 27 new tests (cumulative 63).
- **Relay 3 (c0m-3):** Execution engine with SPENT-on-commencement + roll-forward (RFI-1 Q1 Option C). Wired `markSpent`, write dispatcher (`graph_concept_upsert`), OTM composers (`execution_completed` broadcast, `token_execution_failed` directed to Nomos), `POST /execute` route with 200/202/403 status mapping. Ordering invariant verified (SPENT before execute), credential always released on all exit paths, pre-SPENT deny for unknown action_type. Fixed logger field-collision bug — canonical fields now always win over spread data. 44 new tests (cumulative 107).
- **Relay 4 (c0m-4):** Fail-closed enforcement formalized. `lib/denial-reasons.js` (central DENIAL taxonomy, `DENIAL_SEVERITY`, `DENIAL_CATEGORY`, `assertKnownReason` guardrail), `denial-counter.js` (running counts by reason/category), `denial-broadcaster.js` (`execution_denied` OTM broadcast, fire-and-forget), `execution-stats.js` (attempt/executed/rolled/denied), `server/routes/introspect.js` (relay-4 direct mount). Single `denied()` funnel in engine — counter + broadcaster + audit all fire exactly once per denial. 40 new tests (cumulative 147).
- **Relay 5 (c0m-5):** Append-only execution audit trail (per RFI-1 Q3a — execution audit only, NOT governance archival). `lib/audit-writer.js` (6 event types, POST-only, `X-Infrastructure-Exemption` header), `lib/audit-query.js` (read-only trail lookup), `server/routes/executions.js` (GET /executions/:id). Rotation handler made async + wired to audit. Engine fires audit at attempt/denied/committed/completed/rolled-forward milestones via `fireAudit()` helper. No credential values in any audit record. 33 new tests (cumulative 180).
- **Relay 6 (c0m-6):** Spine integration. `server/index.js` (full `createOrgan` boot — pre-boot Graph probe, spineProxy closure, credential load, dependency graph), `handlers/atm-handler.js` (Thalamus source check + engine dispatch), `handlers/spine-commands.js` (ATM/OTM router), `launchagent/com.coretex.aos-organ.cerberus.plist`. Degraded-mode startup when Graph unreachable. `healthCheck` and `introspectCheck` callbacks expose relay-4 metrics + credential status via the shared `/health` and `/introspect` routes. 25 new tests (cumulative 205).
- **Relay 7 (c0m-7):** CV tests + Vigil registry + entity registration + git init. 9 CV test files (`cv-valid-token`, `cv-expired-token`, `cv-already-spent`, `cv-scope-mismatch`, `cv-missing-token`, `cv-execution-failure-rollforward`, `cv-key-monopoly-audit`, `cv-infrastructure-exemption`, `cv-live-loop`). `test/helpers/cv-fixtures.js` shared harness with mocked Graph fetch. 9 entries in `00-Registry/continuous-verification-registry.yaml` under the `cerberus` group. Entity `urn:llm-ops:entity:cerberus` registered. Migration checklist marked MP-10 complete. Organ registry flipped 🟡→✅. Git initialized. 39 new tests (cumulative 244).

## Module Inventory

- **lib/ (14 modules):** graph-adapter, signature-verifier, token-validator, logger, credential-store, write-executors, roll-forward, execution-engine, denial-reasons, denial-counter, denial-broadcaster, execution-stats, audit-writer, audit-query
- **handlers/ (3):** credential-rotation, atm-handler, spine-commands
- **server/routes/ (5):** validate, credentials, execute, introspect, executions
- **server/index.js:** full createOrgan boot sequence
- **launchagent/:** com.coretex.aos-organ.cerberus.plist (targets -rtime, RunAtLoad:false)

## Test Summary

| Relay | New tests | Cumulative |
|---|---:|---:|
| c0m-1 | 36 | 36 |
| c0m-2 | 27 | 63 |
| c0m-3 | 44 | 107 |
| c0m-4 | 40 | 147 |
| c0m-5 | 33 | 180 |
| c0m-6 | 25 | 205 |
| c0m-7 | 39 | 244 |

All 244 tests pass (`node --test test/*.test.js`, ~290ms).

## Key Architectural Facts

- **Deterministic.** No LLM, no `@anthropic-ai/*`, no `llm-client`. Verified by grep across `lib/`, `server/`, `handlers/`, `test/`.
- **Default = DENY.** Every validation branch defaults to DENY on failure, ambiguity, or exception. The `denied()` funnel enforces the DENIAL taxonomy via `assertKnownReason`.
- **Key Monopoly.** Only Cerberus holds write credentials (Keychain service `com.coretex.cerberus`). Enforced structurally + audited by `cv-key-monopoly-audit`.
- **SPENT-on-commencement with roll-forward** (RFI-1 Q1 Option C). Token marked SPENT BEFORE the executor runs. If the executor fails, Cerberus emits a directed `token_execution_failed` OTM to Nomos; the token stays SPENT.
- **Infrastructure exemptions** (per architectural conclusions §10): `markSpent`, `token_execution_failed` OTM to Nomos, and every `cerberus_audit` write bypass ATM governance. Audit writes carry `X-Infrastructure-Exemption: cerberus-audit-trail`.

## Git

Repository initialized in relay c0m-7. Remote configuration pending — see `120-Repositories/10-Github/00-coretex-agentic/100-cerberus-repositories/aos-cerberus-repos.md` for the planned URLs. Actual GitHub/GitLab repo creation happens via `/cmd-llm-ops-manage` or the repo-creation script post-MP-10.
