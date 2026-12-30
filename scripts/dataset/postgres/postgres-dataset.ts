import { readFile } from 'node:fs/promises';
import pg from 'pg';
import type { DatasetConfig } from '../config.js';
import { generateDataset } from '../generator/generate.js';
import type { DatasetManager, DatasetReport, DatasetRequest } from '../types.js';
import { INTEGRITY_CHECKS } from './integrity-checks.js';
import { loadRows } from './load-rows.js';

const SQL_FOLDER = new URL('../../../database/postgres/', import.meta.url);
const readSql = (path: string) => readFile(new URL(path, SQL_FOLDER), 'utf8');

export async function openPostgresDataset(config: DatasetConfig): Promise<DatasetManager> {
  const client = new pg.Client({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    database: config.POSTGRES_DB,
    user: config.POSTGRES_ADMIN_USER,
    password: config.POSTGRES_ADMIN_PASSWORD,
    connectionTimeoutMillis: 5_000,
    // Fingerprints hash dates as text, so every computer must print them the same way.
    options: '-c TimeZone=UTC -c DateStyle=ISO',
  });
  // DROP ... IF EXISTS reports "does not exist, skipping" as a notice. That is expected.
  client.on('notice', () => undefined);
  await client.connect();

  return {
    async seed(request) {
      await inTransaction(client, async () => {
        await client.query(await readSql('metadata/schema.sql'));
        await dropDataset(client);
        await client.query('CREATE SCHEMA shop');
        await client.query(await readSql('shop/tables.sql'));
        await loadRows(client, generateDataset(request.size, request.seed));
        await client.query(await readSql('shop/constraints.sql'));
        await grantReadAccess(client, config.POSTGRES_APP_USER);
        if (config.POSTGRES_MAINT_USER && config.POSTGRES_MAINT_PASSWORD) {
          await grantIndexMaintenance(client, config.POSTGRES_DB, config.POSTGRES_MAINT_USER, config.POSTGRES_MAINT_PASSWORD);
        }
        if (config.POSTGRES_META_USER && config.POSTGRES_META_PASSWORD) {
          await grantMetadataWriter(client, config.POSTGRES_DB, config.POSTGRES_META_USER, config.POSTGRES_META_PASSWORD);
        }
        await recordLoad(client, request);
      });
      // ANALYZE collects the statistics that the planner's estimates are based on. VACUUM
      // also marks pages as fully visible, which index-only scans depend on. VACUUM cannot
      // run inside a transaction, so this comes last.
      const { rows } = await client.query<{ name: string }>(
        `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = 'shop'`,
      );
      await client.query(`VACUUM (ANALYZE) ${rows.map(({ name }) => name).join(', ')}`);
      await enableStatementStatistics(client);
    },
    reset: () => inTransaction(client, () => dropDataset(client)),
    inspect: () => inspect(client),
    close: () => client.end(),
  };
}

/** All or nothing: if loading fails half way, the previous dataset is still there. */
async function inTransaction(client: pg.Client, work: () => Promise<void>): Promise<void> {
  await client.query('BEGIN');
  try {
    await work();
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

async function dropDataset(client: pg.Client): Promise<void> {
  // CASCADE removes everything inside the schema, including indexes added by hand. It
  // cannot reach qlens_meta, because nothing there depends on the shop.
  await client.query('DROP SCHEMA IF EXISTS shop CASCADE');
  // The first version of the sample data was in "public". Remove those four tables only.
  await client.query(
    'DROP TABLE IF EXISTS public.order_items, public.orders, public.products, public.customers',
  );
  await recordRemovedIndexes(client);
}

/** Written as the command of a removal that QLens did not run. The server writes the same text. */
export const REMOVED_WITH_DATASET =
  '-- Not run by QLens: the index no longer existed, so it was removed another way (for example by npm run db:seed).';

/**
 * Dropping the shop removed every index QLens had created, without QLens. The change log is
 * told, so that an index created later under one of those names, by anyone else, is not
 * taken for QLens's own and cannot be dropped from the page.
 */
async function recordRemovedIndexes(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ exists: boolean }>(`SELECT to_regclass('qlens_meta.index_changes') IS NOT NULL AS exists`);
  if (!rows[0]?.exists) return;
  await client.query(
    `INSERT INTO qlens_meta.index_changes (action, index_name, table_name, columns, command, succeeded)
     SELECT 'drop', index_name, table_name, columns, $1, true FROM (
       SELECT DISTINCT ON (table_name, index_name) table_name, index_name, action, columns
       FROM qlens_meta.index_changes WHERE succeeded
       ORDER BY table_name, index_name, id DESC
     ) last WHERE action = 'create'`,
    [REMOVED_WITH_DATASET],
  );
}

async function grantReadAccess(client: pg.Client, appUser: string): Promise<void> {
  const role = pg.escapeIdentifier(appUser);
  await client.query(`GRANT USAGE ON SCHEMA shop TO ${role}`);
  await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA shop TO ${role}`);
  // By default a role may end its own connections. All of QLens shares one role, so a query
  // could use that to stop everyone else's.
  await client.query(
    `REVOKE EXECUTE ON FUNCTION pg_terminate_backend(integer, bigint), pg_cancel_backend(integer) FROM PUBLIC`,
  );
}

/** Owns the shop tables, so that its members can create indexes on them. Cannot sign in. */
export const SHOP_OWNER_ROLE = 'qlens_shop_owner';

/**
 * PostgreSQL has no privilege for creating an index: only a table's owner may. So the shop
 * tables belong to a role that cannot sign in, and the maintenance user is a member of it.
 * That user can work on the shop tables and write the index change log, and nothing else:
 * it is not a superuser and cannot read or change QLens's other data.
 */
async function grantIndexMaintenance(client: pg.Client, database: string, user: string, password: string): Promise<void> {
  const owner = pg.escapeIdentifier(SHOP_OWNER_ROLE);
  const maintenance = pg.escapeIdentifier(user);
  const roles = await client.query<{ rolname: string }>('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [
    [SHOP_OWNER_ROLE, user],
  ]);
  const exists = (name: string) => roles.rows.some(({ rolname }) => rolname === name);

  if (!exists(SHOP_OWNER_ROLE)) await client.query(`CREATE ROLE ${owner} NOLOGIN`);
  // Roles cannot take parameters, so the password is quoted as a literal by the driver.
  const attributes = `LOGIN PASSWORD ${pg.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`;
  await client.query(`${exists(user) ? 'ALTER' : 'CREATE'} ROLE ${maintenance} ${attributes}`);

  await client.query(`GRANT ${owner} TO ${maintenance}`);
  await client.query(`GRANT CONNECT ON DATABASE ${pg.escapeIdentifier(database)} TO ${maintenance}`);
  // An index is created in the schema of its table, which needs CREATE there.
  await client.query(`GRANT USAGE, CREATE ON SCHEMA shop TO ${owner}`);
  const { rows } = await client.query<{ name: string }>(
    `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = 'shop'`,
  );
  for (const { name } of rows) await client.query(`ALTER TABLE ${name} OWNER TO ${owner}`);

  await client.query(`GRANT USAGE ON SCHEMA qlens_meta TO ${maintenance}`);
  await client.query(`GRANT SELECT, INSERT ON qlens_meta.index_changes TO ${maintenance}`);
}

/** The tables the metadata user may write. It has no rights on the shop. */
export const METADATA_TABLES = ['query_history', 'plan_snapshots', 'benchmark_results', 'saved_queries', 'monitoring_samples'];

/**
 * The server's own writer: query history, benchmarks, saved queries and monitoring samples.
 * It can read and change those five tables and nothing else, so neither user queries nor the
 * index controls share its rights.
 */
async function grantMetadataWriter(client: pg.Client, database: string, user: string, password: string): Promise<void> {
  const writer = pg.escapeIdentifier(user);
  const { rows } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [user]);
  const attributes = `LOGIN PASSWORD ${pg.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`;
  await client.query(`${rows.length > 0 ? 'ALTER' : 'CREATE'} ROLE ${writer} ${attributes}`);
  await client.query(`GRANT CONNECT ON DATABASE ${pg.escapeIdentifier(database)} TO ${writer}`);
  await client.query(`GRANT USAGE ON SCHEMA qlens_meta TO ${writer}`);
  for (const table of METADATA_TABLES) {
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON qlens_meta.${table} TO ${writer}`);
  }
  await client.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA qlens_meta TO ${writer}`);
}

/**
 * pg_stat_statements records statistics for every statement, but only when the server loaded
 * it at start (shared_preload_libraries, set in docker-compose.yml). Creating the extension
 * is harmless either way: QLens checks whether its view can be read and says so.
 */
async function enableStatementStatistics(client: pg.Client): Promise<void> {
  try {
    await client.query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
  } catch (error) {
    console.warn(`pg_stat_statements is not available: ${(error as Error).message}. Monitoring works without it.`);
  }
}

async function recordLoad(client: pg.Client, { sizeName, size, seed }: DatasetRequest): Promise<void> {
  await client.query('INSERT INTO qlens_meta.dataset_loads (size, seed, orders) VALUES ($1, $2, $3)', [
    sizeName,
    seed,
    size.orders,
  ]);
}

async function inspect(client: pg.Client): Promise<DatasetReport> {
  const { rows: tables } = await client.query<{
    name: string;
    estimatedRows: number | null;
    totalBytes: number;
    indexes: string[];
  }>(`
    SELECT c.relname AS "name",
           CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::float8 END AS "estimatedRows",
           pg_total_relation_size(c.oid)::float8 AS "totalBytes",
           ARRAY(SELECT i.indexrelid::regclass::text FROM pg_index i
                 WHERE i.indrelid = c.oid ORDER BY 1) AS "indexes"
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'shop' AND c.relkind = 'r' ORDER BY c.relname`);

  const report: DatasetReport = { load: await readLastLoad(client), tables: [], checks: [] };
  if (tables.length === 0) return report;

  for (const table of tables) {
    // Adding the hash of each row gives the same sum in any row order.
    const { rows } = await client.query<{ exactRows: number; fingerprint: string }>(
      `SELECT count(*)::float8 AS "exactRows",
              md5(coalesce(sum(hashtextextended(t::text, 0)::numeric), 0)::text) AS "fingerprint"
       FROM shop.${pg.escapeIdentifier(table.name)} t`,
    );
    report.tables.push({ ...table, ...(rows[0] as { exactRows: number; fingerprint: string }) });
  }

  for (const { name, sql } of INTEGRITY_CHECKS) {
    const { rows } = await client.query<[string]>({ text: sql, rowMode: 'array' });
    report.checks.push({ name, violations: Number(rows[0]?.[0]) });
  }
  return report;
}

async function readLastLoad(client: pg.Client): Promise<DatasetReport['load']> {
  const { rows: found } = await client.query<{ exists: boolean }>(
    `SELECT to_regclass('qlens_meta.dataset_loads') IS NOT NULL AS exists`,
  );
  if (!found[0]?.exists) return undefined;

  const { rows } = await client.query<{ size: string; seed: number; loadedAt: Date }>(
    `SELECT size, seed, loaded_at AS "loadedAt" FROM qlens_meta.dataset_loads ORDER BY id DESC LIMIT 1`,
  );
  return rows[0];
}
