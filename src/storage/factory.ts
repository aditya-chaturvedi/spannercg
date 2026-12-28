/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */


/**
 * Entry points that open a remote graph store.
 *
 * Callers used to construct `SpannerStore` directly. Going through the factory
 * means the engine is chosen in one place, and callers hold the engine-neutral
 * {@link RemoteGraphStore} type. Spanner (Cloud
 * Spanner or local Omni) and PostgreSQL are supported. The `pg` driver itself
 * is loaded lazily inside postgres-client.ts, so Spanner-only runs never load it.
 *
 * This is the one file under src/storage/ allowed a runtime import of a
 * concrete store (architecture-guards).
 */

import type { SpannerBackendConfig } from '../db/spanner-config';
import { isPostgresBackendConfig, pgPasswordFromEnv, type PostgresBackendConfig } from '../db/pg-config';
import { SpannerStore } from '../db/spanner-store';
import { PostgresStore } from '../db/postgres-store';
import { openOrCreateSpannerStore } from '../db/spanner-push';
import type { RemoteGraphStore, RemoteBackendConfig } from './remote-graph';

function pgOptions(): { password?: string } {
  const password = pgPasswordFromEnv();
  return password === undefined ? {} : { password };
}

/** Open an existing graph store (does not create or probe it). */
export function openGraphStore(cfg: RemoteBackendConfig): RemoteGraphStore {
  if (isPostgresBackendConfig(cfg)) return PostgresStore.open(cfg as PostgresBackendConfig, pgOptions());
  return SpannerStore.open(cfg as SpannerBackendConfig);
}

/** Create the graph store; fails if it already exists. */
export async function createGraphStore(cfg: RemoteBackendConfig): Promise<RemoteGraphStore> {
  if (isPostgresBackendConfig(cfg)) return PostgresStore.create(cfg as PostgresBackendConfig, pgOptions());
  return SpannerStore.create(cfg as SpannerBackendConfig);
}

/** Open the graph store, creating it first if it does not exist (writer-mode entry point). */
export async function openOrCreateGraphStore(cfg: RemoteBackendConfig): Promise<RemoteGraphStore> {
  if (isPostgresBackendConfig(cfg)) return PostgresStore.openOrCreate(cfg as PostgresBackendConfig, pgOptions());
  return openOrCreateSpannerStore(cfg as SpannerBackendConfig);
}
