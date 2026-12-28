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
 * {@link RemoteGraphStore} type. Today the only engine is Spanner (Cloud
 * Spanner or local Omni); a PostgreSQL branch is added here, with its driver
 * loaded lazily, when that backend lands.
 *
 * This is the one file under src/storage/ allowed a runtime import of a
 * concrete store (architecture-guards).
 */

import type { SpannerBackendConfig } from '../db/spanner-config';
import { SpannerStore } from '../db/spanner-store';
import { openOrCreateSpannerStore } from '../db/spanner-push';
import type { RemoteGraphStore } from './remote-graph';

/** Open an existing graph store (does not create or probe it). */
export function openGraphStore(cfg: SpannerBackendConfig): RemoteGraphStore {
  return SpannerStore.open(cfg);
}

/** Create the graph store; fails if it already exists. */
export async function createGraphStore(cfg: SpannerBackendConfig): Promise<RemoteGraphStore> {
  return SpannerStore.create(cfg);
}

/** Open the graph store, creating it first if it does not exist (writer-mode entry point). */
export async function openOrCreateGraphStore(cfg: SpannerBackendConfig): Promise<RemoteGraphStore> {
  return openOrCreateSpannerStore(cfg);
}
