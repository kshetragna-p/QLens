import type pg from 'pg';
import type { Optional, PostgresSnapshot, PostgresStatement } from '../types/monitoring.js';

/**
 * A comment inside every monitoring query. pg_stat_statements keeps comments that sit inside a
 * statement (it drops leading ones), so QLens can leave its own work out of the statement list.
 */
export const MARK = '/* qlens:monitoring */';

const n = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));
const nOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const iso = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : null);

/**
 * Reads PostgreSQL's statistics views in one read-only transaction, so every number comes from
 * the same moment. pg_stat_* views are counters since the last reset; sizes and connection
 * counts are gauges. Everything is readable by the QLens query user, except other roles'
 * session states and statement texts.
 */
export async function collectPostgres(client: pg.ClientBase): Promise<PostgresSnapshot> {
  const at = new Date().toISOString();
  const { rows: [database] } = await client.query<Record<string, unknown>>(`
    SELECT ${MARK} current_database() AS name, current_setting('server_version') AS version,
           pg_database_size(current_database()) AS size_bytes, current_setting('max_connections')::int AS max_connections,
           d.numbackends, d.xact_commit, d.xact_rollback, d.blks_read, d.blks_hit, d.tup_returned, d.tup_fetched,
           d.tup_inserted, d.tup_updated, d.tup_deleted, d.temp_files, d.temp_bytes, d.deadlocks, d.stats_reset
    FROM pg_stat_database d WHERE d.datname = current_database()`);

  const { rows: [sessions] } = await client.query<Record<string, unknown>>(`
    SELECT ${MARK} count(*) FILTER (WHERE state = 'active') AS active,
           count(*) FILTER (WHERE state = 'idle') AS idle,
           count(*) FILTER (WHERE state IN ('idle in transaction', 'idle in transaction (aborted)')) AS idle_in_transaction,
           count(*) FILTER (WHERE state IS NOT NULL AND state NOT IN ('active', 'idle', 'idle in transaction', 'idle in transaction (aborted)')) AS other,
           count(*) FILTER (WHERE state IS NULL) AS hidden
    FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend'`);

  const { rows: tables } = await client.query<Record<string, unknown>>(`
    SELECT ${MARK} t.schemaname, t.relname, t.n_live_tup, t.n_dead_tup, t.seq_scan, t.seq_tup_read, t.idx_scan, t.idx_tup_fetch,
           io.heap_blks_hit, io.heap_blks_read, t.last_analyze, t.last_autoanalyze,
           pg_table_size(t.relid) AS table_bytes, pg_indexes_size(t.relid) AS index_bytes, pg_total_relation_size(t.relid) AS total_bytes
    FROM pg_stat_user_tables t JOIN pg_statio_user_tables io ON io.relid = t.relid
    ORDER BY pg_total_relation_size(t.relid) DESC`);

  const { rows: indexes } = await client.query<Record<string, unknown>>(`
    SELECT ${MARK} s.schemaname, s.relname, s.indexrelname, s.idx_scan, s.idx_tup_read, s.idx_tup_fetch, i.indisunique,
           pg_relation_size(s.indexrelid) AS size_bytes
    FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid
    ORDER BY s.schemaname, s.relname, s.indexrelname`);

  const userTables = tables.map((row) => ({
    schema: String(row.schemaname),
    name: String(row.relname),
    liveRows: n(row.n_live_tup),
    deadRows: n(row.n_dead_tup),
    tableBytes: n(row.table_bytes),
    indexBytes: n(row.index_bytes),
    totalBytes: n(row.total_bytes),
    seqScan: n(row.seq_scan),
    seqTupRead: n(row.seq_tup_read),
    idxScan: nOrNull(row.idx_scan),
    idxTupFetch: nOrNull(row.idx_tup_fetch),
    heapBlksHit: n(row.heap_blks_hit),
    heapBlksRead: n(row.heap_blks_read),
    lastAnalyze: iso(row.last_analyze),
    lastAutoanalyze: iso(row.last_autoanalyze),
  }));

  return {
    engine: 'postgres',
    at,
    database: {
      name: String(database?.name),
      version: String(database?.version),
      sizeBytes: n(database?.size_bytes),
      maxConnections: n(database?.max_connections),
      statsReset: iso(database?.stats_reset),
    },
    connections: {
      total: n(database?.numbackends),
      active: n(sessions?.active),
      idle: n(sessions?.idle),
      idleInTransaction: n(sessions?.idle_in_transaction),
      other: n(sessions?.other),
      hidden: n(sessions?.hidden),
    },
    counters: {
      xactCommit: n(database?.xact_commit),
      xactRollback: n(database?.xact_rollback),
      blksRead: n(database?.blks_read),
      blksHit: n(database?.blks_hit),
      tupReturned: n(database?.tup_returned),
      tupFetched: n(database?.tup_fetched),
      tupInserted: n(database?.tup_inserted),
      tupUpdated: n(database?.tup_updated),
      tupDeleted: n(database?.tup_deleted),
      tempFiles: n(database?.temp_files),
      tempBytes: n(database?.temp_bytes),
      deadlocks: n(database?.deadlocks),
      seqScan: userTables.reduce((sum, table) => sum + table.seqScan, 0),
      idxScan: userTables.reduce((sum, table) => sum + (table.idxScan ?? 0), 0),
    },
    tables: userTables,
    indexes: indexes.map((row) => ({
      schema: String(row.schemaname),
      table: String(row.relname),
      name: String(row.indexrelname),
      sizeBytes: n(row.size_bytes),
      unique: row.indisunique === true,
      idxScan: n(row.idx_scan),
      idxTupRead: n(row.idx_tup_read),
      idxTupFetch: n(row.idx_tup_fetch),
    })),
    statements: await collectStatements(client),
  };
}

/**
 * pg_stat_statements, if it can be read. Three things can stop it: the extension is not
 * created, the server did not load its library at start, or something else failed. A
 * savepoint keeps the rest of the snapshot when the query fails.
 */
async function collectStatements(client: pg.ClientBase): Promise<Optional<PostgresStatement[]>> {
  const { rows } = await client.query<{ schema: string }>(
    `SELECT ${MARK} n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_stat_statements'`,
  );
  const schema = rows[0]?.schema;
  if (!schema) {
    return { status: 'unavailable', reason: 'not-installed', detail: 'The pg_stat_statements extension is not created in this database. npm run db:seed creates it.' };
  }
  await client.query('SAVEPOINT statements');
  try {
    const { rows: statements } = await client.query<Record<string, unknown>>(`
      SELECT ${MARK} queryid::text AS query_id, query, calls, total_exec_time, mean_exec_time, rows, shared_blks_hit, shared_blks_read
      FROM ${client.escapeIdentifier(schema)}.pg_stat_statements
      WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND queryid IS NOT NULL
        AND query NOT LIKE '%/* qlens:monitoring */%' AND query NOT LIKE '%/* qlens:session */%' AND query <> '<insufficient privilege>'
      ORDER BY total_exec_time DESC LIMIT 15`);
    await client.query('RELEASE SAVEPOINT statements');
    return {
      status: 'available',
      value: statements.map((row) => ({
        queryId: String(row.query_id),
        query: String(row.query),
        calls: n(row.calls),
        totalExecMs: n(row.total_exec_time),
        meanExecMs: n(row.mean_exec_time),
        rows: n(row.rows),
        sharedBlksHit: n(row.shared_blks_hit),
        sharedBlksRead: n(row.shared_blks_read),
      })),
    };
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT statements');
    const message = (error as Error).message;
    if (/shared_preload_libraries/.test(message)) {
      return {
        status: 'unavailable',
        reason: 'not-loaded',
        detail: 'The extension exists, but PostgreSQL was not started with shared_preload_libraries=pg_stat_statements. docker-compose.yml sets it; recreate the container with npm run db:up.',
      };
    }
    return { status: 'unavailable', reason: 'error', detail: message };
  }
}
