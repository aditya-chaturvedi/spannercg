# P2 results: registry and job ledger on PostgreSQL

Status: implemented and verified, not yet committed.

## What was built
- `src/db/pg-config.ts`: connection profile, URL parsing, engine selection, password redaction, identifier validation, `defaultPgSchemaId`. Passwords are never part of a serializable profile.
- `src/db/postgres-client.ts`: the only importer of `pg`. Lazy load, per-pool type parsers (int8 to Number with a safe-integer guard, timestamptz to ISO string), error mapping (NOT_FOUND and ALREADY_EXISTS flow through the existing `isNotFound`/`isAlreadyExists`), `withPgRetry`, `PgPool.withTxn` (BEGIN/COMMIT/ROLLBACK, `SET LOCAL` timeout, destroys a broken connection).
- `src/db/pg-schema.ts`: idempotent bootstrap in one transaction under `pg_advisory_xact_lock`, `schema_versions` check, reader-grants helper.
- `src/registry/schema.registry.postgres.sql` (added to `copy-assets`), `postgres-registry-store.ts` (`IRegistryStore`), `postgres-job-ledger.ts` (`IJobLedger`, reuses `ledger-rules.ts`).
- Tests: `pg-config`, `postgres-client` (fake module), `registry-ledger-pg` (4), `registry-data-plane-pg` (6), `registry-chaos-pg` (seeded, 5 by default, 25 in CI), two new architecture guards (only `postgres-client.ts` imports `pg`; PgBouncer-safety lint). Both guards were shown to fail on a violation.
- CI: `pg-integration` job in `ci.yml` (PG 15/17 x direct/PgBouncer, append only), `scripts/ci/pg-start.sh`, `scripts/ci/pg-gate.cjs`.

## Gate evidence
| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| ledger-pg, data-plane-pg on PG 15, PG 17, PgBouncer (PG 17 behind it) | all pass |
| chaos soak, 25 seeds (base 100) | 25/25 on PG 15 direct and behind PgBouncer; CI-style run (PG 15 + PgBouncer, JSON report through `pg-gate.cjs`) also 25/25 |
| 30 parallel `claim()` | exactly one winner |
| Lost COMMIT ack (fault injection) | claim, transition, commitPoint and fail never report a landed write as fenced; a real zombie still gets `false`; no duplicate events |
| Full suite, no PG env (PG suites skip) | 2948 passed, 2 failed, 315 skipped |

Full-suite failures: `daemon-socket-fallback` (also fails on clean `main`, known) and `watcher.test.ts` (a file-watch timing test that failed under whole-suite load; it passes 3 of 3 when run alone and is unrelated to files touched here).

## Scope notes and deviations from the plan
1. **Attach-resolver and `index` push wiring moved to P3.** Nothing can attach to or push a Postgres graph until `PostgresStore` exists, so widening `AttachResolution.cfg` now would add an unreachable branch. P2 delivers `resolvePgProfile`/`isPgSelected` for it to use.
2. **Graph-schema bootstrap belongs to P3** (`schema.postgres.sql`); P2 bootstraps the registry only. `bootstrapPgSchema` is generic and P3 reuses it.
3. **`defaultPgSchemaId` changed from the plan:** a plain `[a-z0-9_]` repo id stays readable (`cg_<id>`); anything lossy (slashes, upper case) or too long gets `_` + 8 hex of sha256, so `a/b` and `a-b` cannot collide. The plan only hashed over-long names.
4. **Lost-ack fault injection** uses an in-process seam (`__setAfterCommitHookForTests`) that simulates a committed transaction whose acknowledgement is lost. It is faithful to the client's view but is not a real killed backend or proxy cut; a network-level test is a candidate for P3 or later.
5. Not tested: Aurora/RDS specifics, IAM auth, real TLS. `pg-copy-streams` is installed but unused until P4.
6. The plan's `registry-failure-matrix-pg` and `registry-job-lifecycle-pg` suites were folded into the ledger, chaos and fault-injection suites; the Omni-shared parametrization (`describeEngine`) was not done.
7. The Omni integration suites were not run (arm64 machine); P1 and P2 change nothing they exercise, but a PR on the fork would run them.

## Dependencies added
`pg`, `pg-copy-streams` (dependencies); `@types/pg`, `@types/pg-copy-streams` (dev).
