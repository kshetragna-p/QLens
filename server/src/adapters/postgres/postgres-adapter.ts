import { performance } from 'node:perf_hooks';
import pg from 'pg';
import type { DatabaseHealth, PoolUsage } from '../../types/health.js';
import type { AdapterResult, PostgresRows, QueryLimits } from '../../types/query.js';
import type { PlanMode } from '../../types/plan.js';
import type { PostgresTable } from '../../types/schema.js';
import { logger } from '../../utils/logger.js';
import type { DatabaseAdapter } from '../database-adapter.js';
import { LimitedSocket } from './limited-socket.js';
import { describePostgresError, toQueryError } from './postgres-errors.js';
import { explainPostgresQuery, measurePostgresQuery, type PostgresMeasurement } from './explain-runner.js';
import { runPostgresQuery } from './query-runner.js';
import { withReadOnlySession } from './read-only-session.js';
import { readPostgresTables } from './schema-reader.js';

export interface PostgresConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  poolMax: number;
  timeoutMs: number;
}

export class PostgresAdapter implements DatabaseAdapter {
  readonly engine = 'postgres';
  private readonly pool: pg.Pool;
  private closing: Promise<void> | undefined;

  constructor(private readonly config: PostgresConfig) {
    // Creating the pool opens nothing. Connections are made when a query first needs one.
    this.pool = new pg.Pool({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      max: config.poolMax,
      connectionTimeoutMillis: config.timeoutMs,
      idleTimeoutMillis: 30_000,
      application_name: 'qlens',
      stream: () => new LimitedSocket(),
      // The demo tables are in the "shop" schema. This lets a query say "orders".
      options: '-c search_path=shop,public',
    });

    // An idle connection emits "error" when the server goes away. Without a listener
    // Node treats that as an uncaught exception and the whole process exits.
    this.pool.on('error', (error) => {
      logger.warn('Lost an idle PostgreSQL connection', { reason: error.message });
    });
  }

  /** Lends a connection in a read-only transaction, for reading statistics views. */
  readStatistics<T>(work: (client: pg.PoolClient) => Promise<T>, timeoutMs: number): Promise<T> {
    return withReadOnlySession(this.pool, timeoutMs, work);
  }

  async checkHealth(): Promise<DatabaseHealth> {
    const startedAt = performance.now();
    try {
      // query_timeout covers a server that accepted the connection and then stopped replying.
      const query = {
        text: `SELECT current_setting('server_version') AS version, current_database() AS database`,
        query_timeout: this.config.timeoutMs,
      };
      const { rows } = await this.pool.query<{ version: string; database: string }>(query);
      const latencyMs = performance.now() - startedAt;

      const row = rows[0];
      if (!row) throw new Error('PostgreSQL returned no rows for the health query');

      return {
        status: 'up',
        engine: this.engine,
        // Debian builds report "17.12 (Debian 17.12-1.pgdg12+1)". Keep the number only.
        version: row.version.split(' ')[0] ?? row.version,
        database: row.database,
        latencyMs,
        pool: this.poolUsage(),
      };
    } catch (error) {
      logger.warn('PostgreSQL health check failed', { reason: String(error) });
      return {
        status: 'down',
        engine: this.engine,
        error: describePostgresError(error),
        pool: this.poolUsage(),
      };
    }
  }

  runQuery(sql: string, limits: QueryLimits): Promise<AdapterResult<PostgresRows>> {
    return runPostgresQuery(this.pool, sql, limits);
  }

  /** Returns the raw output of EXPLAIN. The SQL must already be checked as one SELECT. */
  explain(sql: string, mode: PlanMode, timeoutMs: number): Promise<{ raw: unknown; durationMs: number }> {
    return explainPostgresQuery(this.pool, sql, mode, timeoutMs);
  }

  /** One benchmark run, timed by PostgreSQL. */
  measure(sql: string, timeoutMs: number): Promise<PostgresMeasurement> {
    return measurePostgresQuery(this.pool, sql, timeoutMs);
  }

  async listTables(countExactly: boolean): Promise<PostgresTable[]> {
    try {
      return await readPostgresTables(this.pool, { timeoutMs: this.config.timeoutMs, countExactly });
    } catch (error) {
      throw toQueryError(error, this.config.timeoutMs);
    }
  }

  close(): Promise<void> {
    // pg rejects a second end(), so every caller shares the first one.
    this.closing ??= this.pool.end();
    return this.closing;
  }

  private poolUsage(): PoolUsage {
    const { totalCount, idleCount } = this.pool;
    return { open: totalCount, inUse: totalCount - idleCount, max: this.config.poolMax };
  }
}
