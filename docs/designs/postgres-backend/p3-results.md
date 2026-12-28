# P3 results: PostgresStore (schema, writes, reads, nine traversal ops, shim, serve wiring)

Status: implemented, partly verified (see "Not done"), not yet committed. Merges flagged experimental and undocumented until P4 passes.

## What was built
- `src/db/schema.postgres.sql` (in `copy-assets`) and `getGraphPgDDL()`: `files`, `file_contents`, `nodes`, `edges`, `unresolved_refs`, `name_segment_vocab`, `project_metadata`, `schema_versions`; reduced index set plus a partial index for failed refs. One schema per repo.
- `src/db/postgres-store.ts` (`PostgresStore`, satisfies `RemoteGraphStore`, checked at compile time in `src/storage/conformance.ts`): open/create/openOrCreate/dropGraph, all `GraphStore` reads, keyset pagination, writes by `unnest` (200 files per transaction, 2000 rows per statement), `casMetadata` and `stampMetadataAtomic` (the writer fence), unresolved refs, and all nine `gql*` operations.
- `src/db/remote-rows.ts`: a pure move of the row types and mappers out of `spanner-store.ts`, shared by both engines. Checked line by line against the old file; Spanner behavior is unchanged.
- Serve wiring: `src/storage/factory.ts` (engine chosen in one place), `RemoteBackendConfig` (`src/storage/remote-graph.ts`), `CodeGraph.openAttachedFromConfig` (accepts either engine; PostgreSQL-specific "no graph yet" message), `attach-resolver.ts` (PostgreSQL branch: env pin `SPANNERCG_PG_SCHEMA`, or registry lookup by repo identity), `RepoRouter` (accepts a PostgreSQL registry; `resolveRouterRegistry` used by `engine.ts` and the CLI router), `src/db/pg-preflight.ts` (version >= 15, CREATE privilege, schema/graph presence, typed hints), `drop-repo.ts` (structural `DropGraphHandle`; `graphOpener`/`graphCreator` accept either engine), `context/index.ts` (typed as `RemoteGraphStore`, no `SpannerStore` cast).

## Decisions made during P3 (record)
1. **`edges.source REFERENCES nodes ON DELETE CASCADE`, no FK on `edges.target`.** The plan contradicted itself; this is the analogue of Spanner's interleave (a missing source is rejected, a dangling target is allowed). Verified by test.
2. **NUL policy.** U+0000 is stripped from name, qualified name, docstring, signature, return type, refs and metadata JSON. A file body containing NUL is not stored at all (never altered), so a stored body is exact or absent and the source provider falls back to disk.
3. **Indexed text is clamped to 2000 bytes** (Spanner: 4000 for qualified names) to stay under the btree limit; `name_lower` is written by the client.
4. **Unchanged re-push writes no tuples** (`IS DISTINCT FROM`, `updated_at` excluded). Verified through `ctid`/`xmin`.
5. **Traversal ops.** Neighborhood is one six-leg UNION; directed closure is a recursive CTE with `statement_timeout`; flow witnesses are a client-side level-batched BFS (<= 7 hops, visited cap). P5 may swap in CTEs.
6. **Search.** The shim answers everything (on at every size). The no-shim fallback is LIKE then fuzzy; it has no full-text stage until P5, so exact FTS5 parity is asserted only with the shim (one parity test is skipped under `SPANNERCG_NO_SEARCH_SHIM=1`).
7. **`factory.ts` imports `PostgresStore` statically.** A lazy `require` of a `.ts` file does not resolve under vitest; the `pg` driver itself is still loaded lazily in `postgres-client.ts`, so Spanner-only runs never load it.
8. **Attach selection is environment-only.** `SPANNERCG_BACKEND=postgres` or `SPANNERCG_PG_URL`/`SPANNERCG_PG_HOST` selects the engine; a `config.json` engine field is P6.
9. **Preflight bug found by test:** behind PgBouncer a bad password arrives as `08P01 "SASL authentication failed"`; it is now classified as a login failure, not "cannot reach".
10. A second `dropGraph` is a no-op (`DROP SCHEMA IF EXISTS`), not an error.

## Gate evidence
| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| `postgres-store-pg` (23), `postgres-store-parity-pg` (17), `postgres-attach-pg` (9) | all 49 pass on PG 15, PG 17 and PgBouncer |
| Parity suite with `SPANNERCG_NO_SEARCH_SHIM=1` | 16 passed, 1 skipped (the FTS5-parity test) |
| Traversal ops vs a JS oracle (seeded random graphs with cycles, parallel and dangling edges) | all nine covered and equal |
| Full suite with PG env (PG 15) | 3012 passed, 2 failed, 300 skipped. Failures: `daemon-socket-fallback` (fails on clean `main`, known) and `watcher.test.ts` (timing test under whole-suite load; passes alone) |
| Architecture guards, attach-resolver, repo-router suites | pass |

## Not done (open before P3 can be called complete)
- **`explore` golden-output check against SQLite** and a dedicated shim search-parity suite (plan gate). The parity suite covers `GraphTraverser` and the SEARCH/SCORE port only.
- **Shim startup/memory measurements** at 500k and 1M synthetic nodes, and the warning above 500k.
- **PG ports of `cross-repo-*`, `cli-cross-repo`, `multi-repo-explore`** (the `*-omni` versions).
- **A lock-holding test for the `stampMetadataAtomic` `FOR SHARE` guard.** The current test checks ordering, not that the row stays locked while the stamp transaction is open.
- **Seam-bypass sites still Spanner-only** (P4/P6 scope): `portal/collect.ts`, the search-store openers and writer-side resolution in `bin/codegraph.ts` (`resolveWriterTarget*`, `resolveRegistryTarget`, `pushToSpanner`), `db/spanner-preflight.ts` and `spanner-push-worker.ts` call sites, `memory-mirror.ts` (dead code). A PostgreSQL graph can be served and attached but not yet pushed to by `spannercg index`; test data is written through `PostgresStore` directly.
- Not run here: Omni suites (arm64), Aurora/RDS specifics, real TLS.
