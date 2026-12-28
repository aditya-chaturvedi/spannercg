# Native PostgreSQL backend for SpannerCG

Branch: `feat/postgres-backend`. Status: approved. P0 (spike) done, results in [postgres-backend/p0-results.md](postgres-backend/p0-results.md). P1 (seams) implemented, results in [postgres-backend/p1-results.md](postgres-backend/p1-results.md); P2 implemented (registry + job ledger on Postgres), results in [postgres-backend/p2-results.md](postgres-backend/p2-results.md), implemented, committed (`f4b7e5b`). P3 (PostgresStore + serve wiring) implemented, partly verified, results in [postgres-backend/p3-results.md](postgres-backend/p3-results.md), committed (`6bcf514`). P4 (push pipeline, workers, real CLI) implemented, results in [postgres-backend/p4-results.md](postgres-backend/p4-results.md), awaiting commit approval.

Full detail (interfaces, DDL, per-phase steps, CI): [postgres-backend/detailed-plan.md](postgres-backend/detailed-plan.md).
The challenger's critique: [postgres-backend/council-challenge.md](postgres-backend/council-challenge.md).

## ELI5
SpannerCG keeps its code graph in Google's Cloud Spanner database. We want it to also run on an ordinary PostgreSQL server, such as AWS Aurora, so teams outside GCP can host it. Today the part that reads the graph is already behind a clean interface, but the part that writes it and the part that tracks who is allowed to write are not. So the plan first puts clean interfaces around those two parts without changing behavior. Then it adds Postgres versions one piece at a time, proving each piece against the same tests the Spanner version passes. Existing Spanner users should see no change.

## Before → after
- Before: one storage engine (Cloud Spanner, plus Omni and SQLite for local use). Writing and the job registry call Spanner types directly.
- After: a `PostgresStore`, a Postgres registry and a Postgres job ledger sit beside the Spanner ones. Choose the engine in the connection profile. Everything above the storage layer (MCP tools, extraction, resolution) is unchanged.

## Why it matters
The stated goal is hosting outside GCP (AWS first). Postgres is the portable choice: it runs on RDS, Aurora, Cloud SQL, other clouds, on-prem and in a local container.

## What caused this work
A design conversation comparing a Postgres backend with Neptune and Aurora DSQL. The decision was native Postgres 15+ using native features. A proposer and a challenger agent then checked the plan against the code. Their findings changed it materially (see the Review record).

## Big decisions
1. **Bigger outcome (recommended off):** a managed AWS offering with a Terraform module, IAM-token auth and an engineer query gateway. It takes another phase of work and a network-model decision that only the owner can make. Docs-only in this branch.
2. **Native Postgres 15+, no lowest-common-denominator subset.** Pick: yes. It runs on any Postgres; the DSQL-style subset was dropped at the owner's request.
3. **Seams first (P1), no behavior change.** Pick: yes. Add `WriteSink`, `HydrationSource`, `RemoteGraphStore`, `IRegistryStore` and `IJobLedger` types. The existing `GraphStore` alone is too narrow: `SpannerStore` has about 70 public methods, and the read seam covers 36.
4. **Do not rewrite `JobLedger`.** Pick: extract pure `ledger-rules.ts` and add a separate `PgJobLedger`, with one contract test run over both. A rewrite is the only step that could regress current Spanner users.
5. **Search uses the existing in-memory SearchShim first.** Pick: yes. It already serves production search from an in-memory FTS5 index built from a node table scan, so Postgres gets results identical to SQLite on day one. **Decided by the owner: the shim stays on at every size, including above 500k nodes.** Above the threshold it warns and streams into a temp-file SQLite index; it never switches itself off. Native `tsvector` and `pg_trgm` search (P5) is the fallback used only when the shim is disabled (`SPANNERCG_NO_SEARCH_SHIM=1`) or its FTS5 runtime is missing, and for the portal code search. Explore output therefore stays identical to SQLite for every repo size.
6. **Path queries:** a `isRemoteServing()` predicate separate from traversal capability, plus all nine `gql*` operations implemented in P3 as joins and level-batched BFS. **Decided by the owner: all nine are built in P3.**
7. **Fencing:** `SELECT … FOR UPDATE` on the repos row and `FOR SHARE` guards in the same transaction, not `SERIALIZABLE`. Ledger transactions retry only on 40001 and 40P01, and re-read the outcome after an ambiguous COMMIT. Push workers get the per-slab fence by default, which Spanner workers lack today.
8. **PgBouncer-safe by construction:** schema-qualified names and `SET LOCAL` only, with an architecture-guard lint and a CI leg through a real PgBouncer.
9. **Tests:** GitHub Actions service containers (PG 15 and 17, with and without PgBouncer), `describe.runIf` so Postgres tests skip when no database is available, and a parametrized `describeEngine` helper rather than twin test files.
10. **`pg` is a regular dependency,** loaded lazily. The bundle build uses `npm ci --omit=dev`.
11. **Terraform for AWS and network provisioning:** out of scope here. Document VPN, PrivateLink, bastion or SSM as operator choices.

## Implementation plan
The problem: storage writes and the job registry are welded to Spanner. The idea: put neutral interfaces around them, then add Postgres implementations behind those interfaces. The parts added: a `src/storage/` interface folder, a Postgres client, store, registry and ledger, a Postgres schema per repo, and a setup path. Nothing can be deleted yet; Spanner stays fully supported.

| Phase | What | Gate |
|---|---|---|
| P0 | 2-day throwaway spike on real PG 15/17 behind PgBouncer: type parsing, `COPY` in a transaction, `FOR UPDATE` re-check, collation and lowercase behavior, btree size limits, FK vs no-FK at scale, keyset throughput, including shim startup time at 2M nodes | Decision table committed; confirms or rejects the deferred edge FK |
| P1 | Seams only: `src/storage/*`, `IRegistryStore`, `IJobLedger`, pure ledger rules, error-code abstraction, architecture-guard updates | `tsc` clean, all unit tests, all Omni suites and chaos green, Omni outputs byte-identical |
| P2 | Registry and job ledger on Postgres: client, registry DDL, `PostgresRegistryStore`, `PgJobLedger`, advisory-lock DDL bootstrap, grants helper, attach-resolver support | Ledger, failure-matrix and data-plane suites green on PG 15 and 17, direct and via PgBouncer; 25 seeded chaos runs with zero failures |
| P3 | `PostgresStore`: graph schema, core writes, all reads, nine `gql*` ops, `isRemoteServing()`, shim streaming | Parity suite vs SQLite; `explore` golden outputs identical; two-request MCP test proves per-request memo reset. Shim startup and memory recorded at 500k and 1M synthetic nodes, with the warning shown above 500k. Merges as experimental, undocumented |
| P4 | Push pipeline: deletes, slabs, workers, hydration, default fence | Full journey (index → push → attach → explore) on PG; chaos soak; throughput recorded |
| P5 | Native `tsvector`/`pg_trgm` search with `left()` truncation (fallback only, never auto-selected over the shim), recursive-CTE traversal ops | Top-N overlap threshold on a golden set; CTE ops equal client BFS on fixtures; dense-hub timeout degrades gracefully |
| P6 | `connect --backend postgres`, roles (`cg_reader`, `cg_writer`), docs, config redaction | Setup tests green; CLI end-to-end `connect → repos → explore` on PG in CI |

Key schema rules: `COLLATE "C"` on every key and ordering column (Postgres default collation does not match Spanner or SQLite byte order, which would break the canonical edge-ordering contract); clamp indexed text at 2000 bytes, including `qualified_name`; `edges.source → nodes ON DELETE CASCADE`; **no foreign key on `edges.target`** (P0 showed even a deferred key fails for edges written before their target, which the slab push does by design; see Decisions recorded); `name_lower` is a plain column written by the client with JS `toLowerCase()` and indexed `COLLATE "C"`, because `lower()` under the C collation is ASCII-only; client-side dedupe of node ids per batch to avoid error 21000; one schema per repo, dropped before its registry row on repo removal.

Size: about 11.1k production lines (range 11–13k) and 6.8k test lines (range 6–7k).

### Alternatives
- Neptune: rejected, because the data is mostly relational, search is not built in and it is AWS-only.
- Aurora DSQL: rejected as primary, because of search gaps and transaction row limits; its constraints would also have forced a subset design.
- Rewrite `JobLedger` over a transaction adapter: rejected as the only phase that can regress Spanner users.
- Wire up the memory mirror for Postgres: rejected, see below.

### Trade-offs
- The shim stays on at every size, so client startup and memory grow with repo size (O(N)). Above 500k nodes it warns, and users can opt out with `SPANNERCG_NO_SEARCH_SHIM=1`, accepting native-search ranking.
- Native search ranking will not match Spanner exactly, so the fallback needs its own baselines.
- Roughly 18k lines in total, mostly tests that prove parity.
- Postgres needs a network path for every engineer, which Spanner's public IAM API does not.

### What can't be undone
Nothing: all work stays on the branch and Spanner behavior is unchanged until P3 merges, which ships flagged experimental. An index run against a real Postgres creates schemas and rows there; drop the schema to undo it.

### What's still uncertain
- Aurora-specific behavior (IAM token expiry in pools, `pg_trgm` install rights) cannot be tested in CI and stays unverified until P0 or P6 runs against a real cluster.
- Whether Postgres `lower()` under the C collation matches what callers of `getNodesByLowerName` rely on for non-ASCII names (P0).
- `docs/design/spanner-backend.md` is cited in code comments but is not in the repo, so the original design intent could not be cross-checked.

## Decisions recorded
1. **Shim above 500k nodes: stays on.** Explore output stays identical to SQLite at every size. Cost: startup time and temp-file size grow with the repo; mitigated by a warning, the P0/P3 measurements and the opt-out env var.
2. **Foreign key on `edges.target`: no, per the owner's own fallback rule.** The owner chose a deferrable foreign key unless P0 showed it cannot work. P0 showed it cannot (a deferred key still fails at commit for an edge whose target does not exist yet; the push pipeline writes such edges by design). Integrity stays with the push pipeline, as in Spanner.
3. **All nine `gql*` operations in P3** (about 600 extra lines). Nothing can reject at request time.

## Open items for the owner
None.

## Review record
Council (proposer, then challenger, then proposer rebuttal) replaced the single outside-model read, at the owner's request.

Facts that changed the plan:
- `memory-mirror.ts` is dead code. Nothing imports it. Attach mode is `SpannerStore` + `SearchShim` + `BatchingStore`. Earlier design discussion in this conversation said the mirror serves traversals for graphs under 500k rows; that was wrong.
- The seam is wider than `GraphStore` (about 70 methods).
- `BatchingStore` `gql*` calls reject if the inner store lacks them.

Challenger findings (19, two BLOCKER and nine MAJOR): all accepted by the proposer, each re-checked against the code (see the Council record in the detailed plan). One caution: a council that accepts everything produced less adversarial tension than ideal. The three items where the two sides did not converge are now settled by the owner (see Decisions recorded); P0 then tested the edge foreign key and ruled it out.

No separate outside-model read was run.
