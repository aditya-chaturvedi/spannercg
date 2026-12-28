# P4 results: push pipeline on PostgreSQL

Status: implemented and verified, including multi-process workers and the real CLI. The COPY path and the transaction-granular fence are deferred by design (see "Not done").

## What was built
- **Writer-side resolution** (`attach-resolver.ts`): `resolveWriterTargetSync`/`resolveWriterTarget` and `resolveRegistryTarget` have a PostgreSQL branch. Target = `SPANNERCG_PG_SCHEMA` (env pin) or the repo's derived schema `defaultPgSchemaId(repoId)`, upgraded from the PG registry's recorded name. `hasSpannerBackend()` follows from this.
- **Engine-neutral push entry** (`index.ts` `pushToSpanner`): graph store, registry store and job ledger are opened through `storage/factory.ts` (`openOrCreateGraphStore`, `openOrCreateRegistry`, `graphNameOf`). The claimed-job path, graph fence, plan persistence, takeover healing and `pushRegistry` are unchanged code running over `IRegistryStore`/`IJobLedger`. PostgreSQL-specific "no backend configured" message.
- **CLI** (`bin/codegraph.ts`): `index` preflight (bind, registry gate through `openRegistryReader`), stateless `sync --no-local-state` (store opened through the factory; hydrate runs on `HydrationSource`), PG error hints, PG pin enables the stateless default. Spanner output text is byte-identical (engine-conditional strings).
- `pg-config.ts`: `PgRegistryBackendConfig`, `isPgRegistryTarget`; `isPostgresBackendConfig` now requires a `schema`; `pgPasswordFromEnv` falls back to the password embedded in `SPANNERCG_PG_URL`.
- `PostgresStore.dumpGraphForVerification` fixed (ordering used an alias inside an expression; now byte-order collation and `NULLS FIRST` to match SQLite).
- **Workers and auto-sharding** (`spanner-push-auto.ts`, `spanner-push-worker.ts`, `pg-config.ts`): `pushGraphToSpannerAuto` takes either engine; PostgreSQL workers are selected by `SPANNERCG_PUSHW_ENGINE=postgres`, receive a password-free profile (`serializePgWorkerProfile`/`parsePgWorkerProfile`) and open the store through the factory; the password reaches them through the inherited environment. Each worker's pool is capped (`pgPoolMaxPerWorker`: a budget of `SPANNERCG_PG_PUSH_CONN_BUDGET`, default 32, split over workers plus the parent). The Spanner worker protocol is unchanged (the default when `ENGINE` is unset).
- CI: `pg-gate.cjs` treats every `*chaos*` suite as chaos mode; the chaos step also runs the new graph chaos suite; the deterministic step excludes it. The build runs before the suites (workers and the CLI tests use `dist/`).

## Bugs found by the new tests (fixed)
1. **A password embedded in `SPANNERCG_PG_URL` never reached the store** (only `SPANNERCG_PG_PASSWORD`/`PGPASSWORD` did), so a push with a URL-only configuration failed with a SASL error. P3's attach test hid this by setting the explicit variable.
2. `isPostgresBackendConfig` matched a registry target (engine only), so the registry opened as Spanner. Now both guards require their own discriminating field.
3. `dumpGraphForVerification` raised "column src does not exist" (P3 code, first exercised here).

## Gate evidence
| Check | Result |
|---|---|
| `postgres-journey-pg` (6): index, claimed push, attached `explore` equals local SQLite `explore` for 3 queries; registry records repo and a DONE job; unchanged re-push is a no-op; edit re-pushes one file and restores cross-file fan-in edges, `explore` still equal, node/edge totals equal; delete removes the file and its incoming edges | pass on PG 15, PG 17, PgBouncer |
| `postgres-push-pg` (5): stateless hydrate -> sync -> push equals a from-scratch index (shifted file, parked ref via retry queue, deleted file; supertype family scenario); 6 workers on independent pools with overlapping vocabulary rows; concurrent delete and store on disjoint files plus idempotent re-push; push killed before slab 2 then re-push converges to the golden index | pass on PG 15, PG 17, PgBouncer |
| `postgres-workers-pg` (5): real forked workers fork by row volume and converge to the oracle; a worker crash is re-queued and replaced; an exhausted respawn budget fails the push and a clean re-run self-heals; a push process killed with SIGKILL mid-run leaves a re-diffable remainder (re-push moves exactly the rest); worker profile has no password; pool sizing stays inside the budget | pass on PG 15, PG 17, PgBouncer |
| `postgres-cli-pg` (6), the REAL built CLI: `index --store-source` publishes through the registry; a reader with no checkout attaches via the registry and reads the byte-identical body; a second `index` is refused by the registry gate; `sync --store-source` pushes an edit; default `index` stores symbols only | pass on PG 15, PG 17, PgBouncer |
| `postgres-scip-pg` (3): `sync --scip` writer loop leaves exactly one fresh scip edge; an artifact-only refresh re-pushes exactly the covered file; the run-level SCIP guard sees remote coverage | pass |
| `postgres-shard-pg` (1): 3 concurrent disjoint shards equal a single push; rerun is a no-op; incremental rename stays shard-owned | pass on PG 15, PG 17, PgBouncer |
| `registry-chaos-graph-pg`: the real CLI `sync` crashed at seeded random points (the existing `SPANNERCG_TEST_CRASH_AT` seams: after-claim, after-plan, graph-slab, between-pushes, registry-request, before-commit); heal and a no-op follow every round; the remote graph equals the local one at the end | 12 rounds on PG 15 direct and behind PgBouncer; 8 rounds plus the ledger chaos (25 seeds) through `pg-gate.cjs chaos`: 26 tests pass |
| Deterministic CI gate, run locally as CI runs it (sequential, JSON report, `pg-gate.cjs deterministic`) | 11 suite files, 86 tests, passes on PG 15 direct and behind PgBouncer |
| Full suite (PG 15 env) | 3041 passed, 1 failed (`daemon-socket-fallback`, fails on clean `main`), 300 skipped. One earlier run also failed `mcp-initialize` (a handshake timing assertion); it passes 3 of 3 alone and on the re-run |
| Push throughput (opt-in `SPANNERCG_PG_PERF=1`) | 100k nodes + 100k edges: first push 3.3 s (about 60k rows/s), unchanged re-push 2.1 s. Local container on loopback; not a network or Aurora number; no Spanner Omni baseline measured here |

The `explore` golden-output check that P3 left open is covered by the journey test on this fixture.

## Not done
- **COPY path (P4b)** and the optional **transaction-granular fence**: deferred as the plan allows (COPY is gated on a benchmark; 60k rows/s with unnest is the baseline above). `pg-copy-streams` is still unused.
- **Ported as not applicable:** `batched-ref-cleanup` tests the resolver over local SQLite and is backend-independent, so there is nothing to port. `batchwrite-idempotency` / `-byte-cap` / `-recovery` test Spanner BatchWrite mutation groups; their PostgreSQL counterparts are the idempotent-re-push (`ctid`/`xmin`, P3), duplicate-id, interrupted-push and kill -9 tests above.
- **The deadlock retry path was not exercised.** Six writers on independent pools with overlapping vocabulary rows produced 0 server-detected deadlocks (`pg_stat_database.deadlocks`) on PG 15 direct and behind PgBouncer, so the sorted-row lock order held; whether `withPgRetry` recovers a real 40P01 on the graph write path is covered only by P2's registry tests.
- `pushGraphToSpannerAuto` is still not called from `pushToSpanner` (the production push runs in-process, as for Spanner); workers are reachable only through that function. Wiring it in would change Spanner behavior and is not part of this phase.
- Not tested: `registry-chaos-pg` and the CLI suites on PG 17 in chaos mode (PG 15 direct and PgBouncer only for chaos), Aurora/RDS, real TLS, IAM auth.
- Still Spanner-only: `portal/collect.ts`; `setup`/`connect` for PostgreSQL (P6).
- Not run: Omni suites (arm64). The Spanner changes in this phase are type and branch additions (worker env protocol, factory, resolver); Omni CI on a pull request is the only way to exercise them.
