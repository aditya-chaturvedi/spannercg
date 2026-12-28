# P0 spike results: decision table

Run on 2026-12-27. Targets: PostgreSQL 15 (200k-row scale), PostgreSQL 17.12 direct (2M rows), PostgreSQL 17.12 behind PgBouncer in transaction pooling mode, pool size 4 (2M rows). Docker containers on a Colima VM, Node `pg` client. Script and raw logs: `p0-spike/`. Not tested: Aurora or RDS, or any network latency beyond loopback.

The spike script had one bug (a 32-bit overflow in the T6 edge generator), fixed and T6 rerun on all three targets.

| # | Question | Result | Plan section it edits |
|---|---|---|---|
| T1 | `pg` type parsing | `int8` parses as a string by default; `bytea` is a Buffer and `timestamptz` a Date. A per-client `getTypeParser` that converts `int8` to a number and throws beyond 2^53 works. | P2 client: per-client types with the safe-integer guard. |
| T2a | `COPY` into a temp table, merge, in one transaction through PgBouncer | Works (50,000 rows, all three targets). | COPY path stays a benchmark-gated stretch. No blocker. |
| T2b | Session `SET search_path` under transaction pooling | **105 of 200 reads wrong or failed through PgBouncer** (0 of 200 direct). | Confirms the plan: session `SET` is banned; the architecture-guard lint is required. |
| T2c | `SET LOCAL search_path` inside a transaction, and schema-qualified names | 200 of 200 correct on all targets. | Plan stands: schema-qualified identifiers plus `SET LOCAL` only. |
| T3a | 30 parallel claimers using `SELECT … FOR UPDATE` on the repos row | Exactly one winner on all three targets. | Fencing design stands. |
| T3b | Predicated `UPDATE … WHERE epoch = 0` without a lock | Exactly one winner (READ COMMITTED re-checks the predicate after the lock wait). | Stands. Both patterns usable. |
| T3c | Serializable conflict | Second writer gets SQLSTATE `40001`. | Retry set `40001`, `40P01` stands. Ambiguous-COMMIT handling was **not** exercised here; it needs a fault-injection test in P2. |
| T4a | `lower()` vs JS `toLowerCase()` for non-ASCII | `lower(x COLLATE "C")` agrees on only 3 of 9 samples (ASCII only). Default `en_US.utf8` agrees on 7 of 9 (differs on `İ` and final sigma). `COLLATE "unicode"` agrees on 9 of 9. `C.UTF-8` does not exist in this image. | **Edit:** `name_lower` must not be `lower(name COLLATE "C")`. Make it a plain column written by the client with JS `toLowerCase()` (what `spanner-store.ts` already does for lookups), indexed `COLLATE "C"`. |
| T4b | Ordering | `COLLATE "C"` equals UTF-8 byte order. The default collation does not. JS `<` does not equal byte order for characters above U+FFFF versus U+E000 to U+FFFF. | `COLLATE "C"` on key and order columns stands. The byte-order fixture (emoji, U+E000, U+FF5E) in the parity suite stands. |
| T5 | btree row size limit | Maximum is 2704 bytes of index row. Incompressible text of 2000 and 2600 bytes passes; 2700 fails (`54000`) for `name`, `qualified_name`, `file_path`, and for an `INCLUDE` column. Compressible 20,000-byte text also passes, so the limit depends on content. Node ids are `kind:` plus 32 hex, about 50 bytes. | 2000-byte clamp on all indexed text stands, with margin. `INCLUDE` columns count toward the limit. |
| T6 | Foreign key on `edges.target` | **Fails the owner's condition.** Even `DEFERRABLE INITIALLY DEFERRED` rejects, at commit, an edge whose target node is not there yet (`23503`). Deleting a node with incoming edges fails unless the edges are deleted first, in the same transaction. Insert cost at 1M edges: no FK 4.4 s, immediate 5.1 s, deferred 5.1 to 5.7 s (about 15 to 30 percent). Not run at 5M edges. | **Edit:** no foreign key on `edges.target` (see below). |
| T7 | Keyset scan throughput | 2M rows in 10.2 to 11.2 s (about 180k to 200k rows per second), direct and through PgBouncer, 20,000-row pages, about 75 to 105 MB heap. Build of the FTS5 index from those rows was **not** measured. | Shim startup budget: fetch is about 11 s at 2M nodes. P3 gate must measure FTS5 build time and temp-file size at 500k, 1M and 2M. |
| T8a | Text-search tokens | `to_tsvector('simple', …)` splits `foo_bar` into `foo`, `bar` and keeps `a.b.c` whole; it does not split `camelCase`. | P5 native search must use the repo's own identifier segmentation (`parseQuery`, `name_segment_vocab`) rather than relying on tsvector tokenization. |
| T8b | tsvector size limit | Confirmed: errors above 1 MB (`54000`). `left()` truncation avoids it. | P5 stays as planned. |
| T8c | `pg_trgm` | Available and creatable on stock Postgres 17. Aurora and RDS availability not verified. | P6 preflight reports it; fallback is prefix-only substring search. |

## Decision: edges.target foreign key
The owner's rule: use a deferrable foreign key, and fall back to no foreign key if P0 shows it cannot work. P0 shows it cannot work, for two reasons:

1. **Measured:** a deferred foreign key still fails at commit for an edge whose target does not exist yet.
2. **In the code:** `spanner-push.ts:312-314` stages edges per slab and states that targets are "NOT-ENFORCED keys", and sharded workers push disjoint files. So edges routinely land before their target nodes. A foreign key would need a two-pass push (all nodes, then all edges) and a fully ordered multi-process push, which is a much larger change.

So the plan uses **no foreign key on `edges.target`**, keeping integrity in the push pipeline as Spanner does. `edges.source → nodes ON DELETE CASCADE` is unaffected.

## Not covered by P0
- Aurora or RDS behavior (IAM tokens, parameter groups, extension permissions).
- Ambiguous-COMMIT outcome after a lost connection (needs fault injection, a P2 gate).
- The 5M-edge foreign-key benchmark (moot now).
- FTS5 build time and memory at scale (moved to the P3 gate).
