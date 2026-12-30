import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { DEMO_SCHEMA, MANAGED_COMMENT, quoteIdentifier } from '../advisor/index-spec.js';
import { toQueryError } from '../adapters/postgres/postgres-errors.js';
import type { IndexChange, IndexColumnSpec } from '../types/advisor.js';
import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';
import { REMOVED_OUTSIDE_QLENS, type CreatePlan, type DropPlan, type IndexMaintenance, type InspectedIndex } from './index-maintenance.js';

export interface MaintenanceConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  timeoutMs: number;
}

/** Index builds read the whole table. Large demo tables take seconds, not minutes. */
const BUILD_TIMEOUT_MS = 120_000;
/** If another session holds a conflicting lock, give up instead of queueing behind it. */
const LOCK_TIMEOUT_MS = 5_000;

const NOT_READY = 'The maintenance role is not set up. Run npm run db:seed once, with POSTGRES_MAINT_USER and POSTGRES_MAINT_PASSWORD in .env.';

const INDEXES_QUERY = `
  SELECT c.relname AS "target",
         ic.relname AS "name",
         pg_get_indexdef(i.indexrelid) AS "definition",
         i.indisprimary AS "primary",
         i.indisunique AS "unique",
         EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid) AS "usedByConstraint",
         obj_description(i.indexrelid, 'pg_class') AS "comment",
         -- Plain B-tree key columns with their direction; null for anything QLens never creates.
         CASE WHEN i.indpred IS NULL AND i.indexprs IS NULL AND i.indnatts = i.indnkeyatts AND am.amname = 'btree' THEN (
           SELECT json_agg(json_build_object('name', a.attname, 'order', CASE WHEN k.opt & 1 = 1 THEN 'desc' ELSE 'asc' END) ORDER BY k.ord)
           FROM unnest(i.indkey::int2[], i.indoption::int2[]) WITH ORDINALITY AS k(attnum, opt, ord)
           JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
         ) END AS "columns"
  FROM pg_index i
  JOIN pg_class ic ON ic.oid = i.indexrelid
  JOIN pg_am am ON am.oid = ic.relam
  JOIN pg_class c ON c.oid = i.indrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1`;

interface ChangeRow {
  id: string;
  action: 'create' | 'drop';
  index_name: string;
  table_name: string;
  columns: IndexColumnSpec[];
  command: string;
  succeeded: boolean;
  error_message: string | null;
  duration_ms: number | null;
  changed_at: Date;
}

/**
 * A separate pool, signed in as the maintenance role, which owns the shop tables through a
 * role membership. The read-only pool that runs user queries can never create an index.
 */
export class PostgresMaintenance implements IndexMaintenance {
  private readonly pool: pg.Pool;

  constructor(private readonly config: MaintenanceConfig) {
    this.pool = new pg.Pool({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      max: 2,
      connectionTimeoutMillis: config.timeoutMs,
      idleTimeoutMillis: 10_000,
      application_name: 'qlens-maintenance',
    });
    this.pool.on('error', (error) => logger.warn('Lost an idle maintenance connection', { reason: error.message }));
  }

  async listIndexes(): Promise<InspectedIndex[]> {
    try {
      // query_timeout is a pg option that its QueryConfig type does not list.
      const query = { text: INDEXES_QUERY, values: [DEMO_SCHEMA], query_timeout: this.config.timeoutMs };
      const { rows } = await this.pool.query<InspectedIndex>(query);
      return rows;
    } catch (error) {
      throw this.toError(error, this.config.timeoutMs);
    }
  }

  async readChanges(limit: number): Promise<IndexChange[]> {
    try {
      const query = {
        text: 'SELECT * FROM qlens_meta.index_changes ORDER BY id DESC LIMIT $1',
        values: [limit],
        query_timeout: this.config.timeoutMs,
      };
      const { rows } = await this.pool.query<ChangeRow>(query);
      return rows.map(toChange);
    } catch (error) {
      throw this.toError(error, this.config.timeoutMs);
    }
  }

  async createdByQLens(): Promise<Map<string, IndexColumnSpec[]>> {
    try {
      const query = {
        text: `SELECT table_name, index_name, columns FROM (
                 SELECT DISTINCT ON (table_name, index_name) table_name, index_name, action, columns
                 FROM qlens_meta.index_changes WHERE succeeded
                 ORDER BY table_name, index_name, id DESC
               ) last WHERE action = 'create'`,
        query_timeout: this.config.timeoutMs,
      };
      const { rows } = await this.pool.query<{ table_name: string; index_name: string; columns: IndexColumnSpec[] }>(query);
      return new Map(rows.map((row) => [`${row.table_name}/${row.index_name}`, row.columns]));
    } catch (error) {
      throw this.toError(error, this.config.timeoutMs);
    }
  }

  async recordRemoved(target: string, name: string, columns: IndexColumnSpec[]): Promise<void> {
    try {
      const query = {
        text: `INSERT INTO qlens_meta.index_changes (action, index_name, table_name, columns, command, succeeded)
               VALUES ('drop', $1, $2, $3, $4, true)`,
        values: [name, target, JSON.stringify(columns), REMOVED_OUTSIDE_QLENS],
        query_timeout: this.config.timeoutMs,
      };
      await this.pool.query(query);
    } catch (error) {
      throw this.toError(error, this.config.timeoutMs);
    }
  }

  async createIndex(plan: CreatePlan): Promise<IndexChange> {
    return this.change('create', plan, async (client) => {
      await client.query(plan.command);
      // A second marker besides the name: the comment travels with the index.
      await client.query(`COMMENT ON INDEX ${quoteIdentifier(DEMO_SCHEMA)}.${quoteIdentifier(plan.name)} IS ${pg.escapeLiteral(MANAGED_COMMENT)}`);
    });
  }

  async dropIndex(plan: DropPlan): Promise<IndexChange> {
    return this.change('drop', plan, async (client) => {
      // Checked again inside the transaction. DROP INDEX then waits for an exclusive lock,
      // so nothing can change the index between this check and the drop.
      const { rows } = await client.query<InspectedIndex>(`${INDEXES_QUERY} AND ic.relname = $2 AND c.relname = $3`, [DEMO_SCHEMA, plan.name, plan.target]);
      const found = rows[0];
      if (!found) throw new AppError(404, 'INDEX_NOT_FOUND', `${plan.target} has no index called ${plan.name}.`);
      const reason = protectedByCatalog(found);
      if (reason) throw new AppError(403, 'INDEX_PROTECTED', reason);
      await client.query(plan.command);
    });
  }

  close(): Promise<void> {
    return this.pool.end();
  }

  private async change(action: 'create' | 'drop', plan: CreatePlan | DropPlan, work: (client: pg.PoolClient) => Promise<void>): Promise<IndexChange> {
    let client: pg.PoolClient;
    try {
      client = await this.pool.connect();
    } catch (error) {
      throw this.toError(error, this.config.timeoutMs);
    }
    const onError = (error: Error) => logger.warn('Maintenance connection failed while in use', { reason: error.message });
    client.on('error', onError);
    const startedAt = performance.now();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
      await client.query(`SET LOCAL statement_timeout = ${BUILD_TIMEOUT_MS}`);
      await work(client);
      const change = await this.record(client, action, plan, null, performance.now() - startedAt);
      await client.query('COMMIT');
      return change;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      const durationMs = performance.now() - startedAt;
      // A refusal by QLens ran nothing, so there is nothing to record. A database error is
      // recorded, because the command was really attempted.
      if (!(error instanceof AppError)) {
        await this.record(client, action, plan, error instanceof Error ? error.message : String(error), durationMs).catch((recordError: unknown) =>
          logger.warn('Could not record a failed index change', { reason: String(recordError) }),
        );
      }
      throw this.toError(error, BUILD_TIMEOUT_MS);
    } finally {
      client.off('error', onError);
      client.release();
    }
  }

  private async record(client: pg.PoolClient, action: 'create' | 'drop', plan: CreatePlan | DropPlan, errorMessage: string | null, durationMs: number): Promise<IndexChange> {
    const { rows } = await client.query<ChangeRow>(
      `INSERT INTO qlens_meta.index_changes (action, index_name, table_name, columns, command, succeeded, error_message, duration_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [action, plan.name, plan.target, JSON.stringify(plan.columns), plan.command, errorMessage === null, errorMessage, durationMs],
    );
    return toChange(rows[0] as ChangeRow);
  }

  private toError(error: unknown, timeoutMs: number): unknown {
    const code = (error as { code?: unknown } | null)?.code;
    // Missing role, missing log table, or tables not owned by the maintenance role.
    if (code === '28P01' || code === '28000' || code === '42P01' || code === '42501' || code === '3F000') {
      return new AppError(503, 'INDEX_CONTROLS_NOT_READY', `${NOT_READY} PostgreSQL said: ${(error as Error).message}`);
    }
    return toQueryError(error, timeoutMs);
  }
}

/** Reasons from the catalog that make an index untouchable, whoever created it. */
export function protectedByCatalog(index: InspectedIndex): string | null {
  if (index.primary) return `${index.name} backs the primary key of ${index.target}.`;
  if (index.unique) return `${index.name} is unique: it enforces a rule on the data, not just speed.`;
  if (index.usedByConstraint) return `A constraint on ${index.target} depends on ${index.name}.`;
  if (index.comment !== null && index.comment !== MANAGED_COMMENT) return `${index.name} has a comment that QLens did not write.`;
  return null;
}

function toChange(row: ChangeRow): IndexChange {
  return {
    id: String(row.id),
    action: row.action,
    indexName: row.index_name,
    target: row.table_name,
    columns: row.columns,
    command: row.command,
    succeeded: row.succeeded,
    errorMessage: row.error_message,
    durationMs: row.duration_ms,
    changedAt: row.changed_at.toISOString(),
  };
}
