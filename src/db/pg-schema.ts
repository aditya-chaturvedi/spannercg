/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */


/**
 * Schema bootstrap for the PostgreSQL backend.
 *
 * Every DDL run is ONE transaction guarded by `pg_advisory_xact_lock` (a
 * transaction-scoped lock, safe under PgBouncer transaction pooling), so
 * concurrent first-pushers and shard workers cannot interleave. A
 * `schema_versions` row records what was applied; a re-run is a no-op.
 */

import * as fs from 'fs';
import * as path from 'path';
import { assertPgIdentifier, quotePgIdent } from './pg-config';
import type { PgPool } from './postgres-client';

export const REGISTRY_SCHEMA_VERSION = 1;

/** Read a bundled .sql asset from src/ (ts-node/vitest) or dist/ (built). */
export function readPgSqlAsset(relFromSrc: string): string {
  const here = path.resolve(__dirname, '..');
  const candidates = [path.join(here, relFromSrc), path.join(here, '..', 'src', relFromSrc)];
  for (const p of candidates) {
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  }
  throw new Error(`PostgreSQL schema asset not found: ${relFromSrc}`);
}

export const GRAPH_SCHEMA_VERSION = 1;

export function getGraphPgDDL(): string {
  return readPgSqlAsset('db/schema.postgres.sql');
}

export function getRegistryPgDDL(): string {
  return readPgSqlAsset('registry/schema.registry.postgres.sql');
}

/**
 * Create `schemaName` and apply `ddl` once. Returns true if it applied the DDL,
 * false if `component` was already at `version`.
 */
export async function bootstrapPgSchema(
  pool: PgPool,
  schemaName: string,
  component: string,
  version: number,
  ddl: string
): Promise<boolean> {
  assertPgIdentifier(schemaName, 'schema');
  const q = quotePgIdent(schemaName);
  return pool.withTxn(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`spannercg:${schemaName}`]);
    await c.query(`CREATE SCHEMA IF NOT EXISTS ${q}`);
    await c.query(`SET LOCAL search_path = ${q}, public`);
    const has = await c.query<{ reg: string | null }>(`SELECT to_regclass($1) AS reg`, [`${q}.schema_versions`]);
    if (has.rows[0]?.reg) {
      const cur = await c.query<{ version: number }>(
        `SELECT version FROM ${q}.schema_versions WHERE component = $1`, [component]
      );
      if (cur.rows[0] && Number(cur.rows[0].version) >= version) return false;
    }
    await c.query(ddl);
    await c.query(
      `INSERT INTO ${q}.schema_versions (component, version) VALUES ($1, $2)
       ON CONFLICT (component) DO UPDATE SET version = EXCLUDED.version`,
      [component, version]
    );
    return true;
  });
}

/** Does the schema exist with the component recorded? (read-only probe) */
export async function pgSchemaReady(pool: PgPool, schemaName: string, component: string): Promise<boolean> {
  assertPgIdentifier(schemaName, 'schema');
  const q = quotePgIdent(schemaName);
  const has = await pool.query<{ reg: string | null }>(`SELECT to_regclass($1) AS reg`, [`${q}.schema_versions`]);
  if (!has.rows[0]?.reg) return false;
  const cur = await pool.query(`SELECT 1 FROM ${q}.schema_versions WHERE component = $1`, [component]);
  return cur.rows.length > 0;
}

/** Reader role grants: USAGE + SELECT now and for future tables. */
export async function grantPgReader(pool: PgPool, schemaName: string, role: string): Promise<void> {
  assertPgIdentifier(schemaName, 'schema');
  assertPgIdentifier(role, 'role');
  const q = quotePgIdent(schemaName);
  const r = quotePgIdent(role);
  await pool.withTxn(async (c) => {
    await c.query(`GRANT USAGE ON SCHEMA ${q} TO ${r}`);
    await c.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${q} TO ${r}`);
    await c.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA ${q} GRANT SELECT ON TABLES TO ${r}`);
  });
}
