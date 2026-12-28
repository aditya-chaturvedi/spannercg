# P1 results: seams, no behavior change

## What was built
- `src/storage/remote-graph.ts`: `WriteSink`, `HydrationSource`, `TraversalOps`, `RemoteGraphStore`, derived from `SpannerStore` with `Pick`/`Omit` so they cannot drift. `src/storage/registry.ts`: `IRegistryStore`, `IJobLedger`, derived from `RegistryStore` and `JobLedger`.
- `src/storage/conformance.ts`: compile-time assertions that the Spanner classes satisfy the contracts. Checked that an impossible assertion fails `tsc`.
- `src/storage/errors.ts`: `isNotFound`, `isAlreadyExists`, `backendCodeOf` with exactly the old inline Spanner semantics. Replaced the raw `5`/`6` checks in `spanner-push.ts`, `drop-repo.ts` and `bin/codegraph.ts` (two sites). `setup/wizard.ts` is deliberately left as it was: its original check read only `err.code`, so the helper (`grpcCode ?? code`) would not be strictly identical.
- `src/storage/factory.ts`: `openGraphStore`, `createGraphStore`, `openOrCreateGraphStore`. `index.ts` and `spanner-push-auto.ts` now open stores through it.
- `src/registry/ledger-rules.ts`: pure `classifyActiveJob`, `isFenced`, `artifactBlocksClaim`, `nextWriterEpoch`. `job-ledger.ts` calls them; its transaction code is otherwise untouched.
- `CodeGraph.isRemoteServing()` (plain predicate); `getRemoteGraphOps()` unchanged in meaning. `SpannerStore.dropGraph()` alias.
- Retyped: `spanner-push.ts` (`WriteSink`), `spanner-hydrate.ts` (`HydrationSource`), `index.ts` (`RemoteGraphStore`), `registry-push.ts` and `drop-repo.ts` (`IRegistryStore`), `HeartbeatRunner` (`IJobLedger`).
- Tests: `ledger-rules.test.ts` (18, including an equivalence check against a literal copy of the original inline logic over a grid of inputs), `storage-errors.test.ts` (3), and an architecture guard for `src/storage/` (no driver imports; only `factory.ts` may import a concrete store at runtime; verified it fails on a violation).

## Verification
- `tsc --noEmit` clean.
- Unit suite, run in the sandbox: 2794 passed / 107 failed before, 2816 passed / 107 failed after. The set of failing tests is identical. The 107 failures are in 23 files that need local sockets or the network (for example `listen EPERM`), which the sandbox blocks, so those files are **not verified** by this comparison.
- Omni integration and chaos suites **were not run** (they need a Spanner Omni container).

## Scope changes from the approved plan
- Deferred `src/db/remote-rows.ts` (extracting engine-neutral row mappers) to P3, where a second consumer exists. Extracting it now would add churn with no benefit.
- Deferred widening `AttachResolution`/global-config types to a Spanner-or-Postgres union and the `PostgresBackendConfig` type to P2, where the attach resolver gains Postgres support. Widening now would force narrowing in every consumer with nothing inhabiting the new member.
- Deferred the "PG-only env makes `index` push" test to P2, since the Postgres env resolution it exercises does not exist yet.
- Not migrated to the factory yet: `bin/codegraph.ts`, `portal/collect.ts`, `drop-repo.ts` openers and the push worker still call `SpannerStore.open` directly. They move when each is touched in P2 to P4.
