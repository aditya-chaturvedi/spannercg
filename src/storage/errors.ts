/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */


/**
 * Engine-neutral error classification for storage backends.
 *
 * Callers used to compare raw gRPC codes (`code === 5`, `code === 6`) inline.
 * Those checks now go through these predicates so a second engine can map its
 * own error codes (PostgreSQL SQLSTATE) to the same meanings without touching
 * every call site.
 *
 * The Spanner mapping below is exactly what the inline checks did: prefer the
 * `grpcCode` the store attaches when it wraps a client failure
 * (`SpannerBackendError`), else the raw client `code`.
 */

const GRPC_NOT_FOUND = 5;
const GRPC_ALREADY_EXISTS = 6;

/** The numeric backend code of an error: `grpcCode` if present, else `code`. */
export function backendCodeOf(err: unknown): number | undefined {
  const e = err as { grpcCode?: number; code?: number } | null | undefined;
  return e?.grpcCode ?? e?.code;
}

/** The database/schema/table does not exist (Spanner gRPC NOT_FOUND). */
export function isNotFound(err: unknown): boolean {
  return backendCodeOf(err) === GRPC_NOT_FOUND;
}

/** Creating something that already exists (Spanner gRPC ALREADY_EXISTS). */
export function isAlreadyExists(err: unknown): boolean {
  return backendCodeOf(err) === GRPC_ALREADY_EXISTS;
}
