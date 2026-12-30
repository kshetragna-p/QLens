import pg from 'pg';
import type { Benchmark } from '../types/benchmark.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { HistoryEntry, HistoryFilter, SavedQuery } from '../types/history.js';
import type { PlanResult } from '../types/plan.js';
import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';
import { duplicateName, type MetadataStore, type StoredSample } from './metadata-store.js';

export interface PostgresMetadataConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  timeoutMs: number;
}

interface HistoryRow {
  id: string;
  engine: DatabaseEngine;
  action: HistoryEntry['action'];
  mode: HistoryEntry['mode'];
  query_text: string;
  executed_at: Date;
  status: HistoryEntry['status'];
  duration_ms: number | null;
  duration_measurement: HistoryEntry['durationMeasurement'];
  database_duration_ms: number | null;
  row_count: string | null;
  truncated: boolean;
  metrics: HistoryEntry['metrics'];
  error_code: string | null;
  error_message: string | null;
  benchmark_id: string | null;
  has_plan: boolean;
  total?: string;
}

const HISTORY_COLUMNS = `h.id, h.engine, h.action, h.mode, h.query_text, h.executed_at, h.status, h.duration_ms,
  h.duration_measurement, h.database_duration_ms, h.row_count, h.truncated, h.metrics, h.error_code, h.error_message,
  h.benchmark_id, EXISTS (SELECT 1 FROM qlens_meta.plan_snapshots p WHERE p.history_id = h.id) AS has_plan`;

function toEntry(row: HistoryRow): HistoryEntry {
  return {
    id: row.id,
    engine: row.engine,
    action: row.action,
    mode: row.mode,
    query: row.query_text,
    status: row.status,
    at: row.executed_at.toISOString(),
    durationMs: row.duration_ms,
    durationMeasurement: row.duration_measurement,
    databaseDurationMs: row.database_duration_ms,
    rowCount: row.row_count === null ? null : Number(row.row_count),
    truncated: row.truncated,
    metrics: row.metrics,
    error: row.error_code ? { code: row.error_code, message: row.error_message ?? '' } : null,
    hasPlan: row.has_plan,
    benchmarkId: row.benchmark_id,
  };
}

/** % and _ are wildcards in LIKE. A search for "100%" means the text, so they are escaped. */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

/**
 * Keeps QLens's records in PostgreSQL's qlens_meta schema, as the metadata user. That user
 * can change these tables only: it has no rights on the shop, and user queries never run here.
 */
export class PostgresMetadataStore implements MetadataStore {
  readonly kind = 'postgres';
  private readonly pool: pg.Pool;

  constructor(config: PostgresMetadataConfig) {
    this.pool = new pg.Pool({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      max: 3,
      connectionTimeoutMillis: config.timeoutMs,
      idleTimeoutMillis: 30_000,
      application_name: 'qlens-metadata',
      // A slow metadata write must never hold up a request for long.
      options: '-c statement_timeout=5000',
    });
    this.pool.on('error', (error) => logger.warn('Lost an idle metadata connection', { reason: error.message }));
  }

  private async query<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<pg.QueryResult<T>> {
    try {
      return await this.pool.query<T>(text, values);
    } catch (error) {
      if (error instanceof AppError) throw error;
      const code = (error as { code?: string }).code;
      // 23505: a unique constraint. The only one a caller can break is a saved query's name.
      if (code === '23505') throw error;
      logger.warn('Metadata query failed', { reason: (error as Error).message, code });
      throw new AppError(503, 'METADATA_UNAVAILABLE', 'QLens could not reach its metadata in PostgreSQL. Is PostgreSQL running, and has npm run db:seed created the metadata user?');
    }
  }

  async addHistory(entry: HistoryEntry, plan: PlanResult | null): Promise<void> {
    const client = await this.pool.connect().catch((error: Error) => {
      logger.warn('Metadata connection failed', { reason: error.message });
      throw new AppError(503, 'METADATA_UNAVAILABLE', 'QLens could not reach its metadata in PostgreSQL.');
    });
    // A connection lost mid-transaction emits 'error' on the client, which would end the
    // process without a listener. The failed query reports it below.
    const ignore = () => undefined;
    client.on('error', ignore);
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO qlens_meta.query_history (id, engine, action, mode, query_text, executed_at, status, duration_ms,
           duration_measurement, database_duration_ms, row_count, truncated, metrics, error_code, error_message, benchmark_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (id) DO NOTHING`,
        [
          entry.id,
          entry.engine,
          entry.action,
          entry.mode,
          entry.query,
          entry.at,
          entry.status,
          entry.durationMs,
          entry.durationMeasurement,
          entry.databaseDurationMs,
          entry.rowCount,
          entry.truncated,
          JSON.stringify(entry.metrics),
          entry.error?.code ?? null,
          entry.error?.message ?? null,
          entry.benchmarkId,
        ],
      );
      if (plan) {
        await client.query('INSERT INTO qlens_meta.plan_snapshots (history_id, plan) VALUES ($1, $2) ON CONFLICT DO NOTHING', [entry.id, JSON.stringify(plan)]);
      }
      await client.query('COMMIT');
    } catch (error) {
      broken = error as Error;
      await client.query('ROLLBACK').catch(() => undefined);
      logger.warn('Could not record history', { reason: broken.message });
      throw new AppError(503, 'METADATA_UNAVAILABLE', 'QLens could not write its history to PostgreSQL.');
    } finally {
      client.off('error', ignore);
      // A connection that failed is discarded rather than returned to the pool.
      client.release(broken);
    }
  }

  async listHistory({ engine, action, status, search, limit, offset }: HistoryFilter) {
    const conditions: string[] = [];
    const values: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      values.push(value);
      conditions.push(sql.replace('?', `$${values.length}`));
    };
    if (engine) add('h.engine = ?', engine);
    if (action) add('h.action = ?', action);
    if (status) add('h.status = ?', status);
    if (search) add('h.query_text ILIKE ?', likePattern(search));
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    values.push(limit, offset);
    const { rows } = await this.query<HistoryRow>(
      `SELECT ${HISTORY_COLUMNS}, count(*) OVER () AS total FROM qlens_meta.query_history h ${where}
       ORDER BY h.executed_at DESC, h.id LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    // Past the last page there are no rows to carry the total, so it is counted separately.
    const total =
      rows[0]?.total !== undefined
        ? Number(rows[0].total)
        : Number((await this.query<{ n: string }>(`SELECT count(*) AS n FROM qlens_meta.query_history h ${where}`, values.slice(0, -2))).rows[0]?.n ?? 0);
    return { entries: rows.map(toEntry), total };
  }

  async getHistory(id: string) {
    const { rows } = await this.query<HistoryRow>(`SELECT ${HISTORY_COLUMNS} FROM qlens_meta.query_history h WHERE h.id = $1`, [id]);
    return rows[0] ? toEntry(rows[0]) : null;
  }

  async getPlan(id: string) {
    const { rows } = await this.query<{ plan: PlanResult }>('SELECT plan FROM qlens_meta.plan_snapshots WHERE history_id = $1', [id]);
    return rows[0]?.plan ?? null;
  }

  async deleteHistory(id: string) {
    const { rowCount } = await this.query('DELETE FROM qlens_meta.query_history WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }

  async clearHistory(engine?: DatabaseEngine) {
    const { rowCount } = engine
      ? await this.query('DELETE FROM qlens_meta.query_history WHERE engine = $1', [engine])
      : await this.query('DELETE FROM qlens_meta.query_history');
    return rowCount ?? 0;
  }

  async pruneHistory(keep: number) {
    await this.query(
      `DELETE FROM qlens_meta.query_history WHERE id IN (
         SELECT id FROM qlens_meta.query_history ORDER BY executed_at DESC OFFSET $1)`,
      [keep],
    );
  }

  async saveBenchmark(benchmark: Benchmark) {
    await this.query(
      `INSERT INTO qlens_meta.benchmark_results (id, engine, status, tag, document, started_at, finished_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, document = EXCLUDED.document, finished_at = EXCLUDED.finished_at`,
      [
        benchmark.id,
        benchmark.config.engine,
        benchmark.status,
        benchmark.config.tag ?? null,
        JSON.stringify(benchmark),
        benchmark.environment.startedAt,
        benchmark.environment.finishedAt,
      ],
    );
  }

  async getBenchmark(id: string) {
    const { rows } = await this.query<{ document: Benchmark }>('SELECT document FROM qlens_meta.benchmark_results WHERE id = $1', [id]);
    return rows[0]?.document ?? null;
  }

  async listBenchmarks({ tag, limit }: { tag?: string; limit: number }) {
    const { rows } = tag
      ? await this.query<{ document: Benchmark }>(
          `SELECT document FROM qlens_meta.benchmark_results WHERE ${tag.endsWith(':') ? 'starts_with(tag, $1)' : 'tag = $1'}
           ORDER BY started_at DESC LIMIT $2`,
          [tag, limit],
        )
      : await this.query<{ document: Benchmark }>('SELECT document FROM qlens_meta.benchmark_results ORDER BY started_at DESC LIMIT $1', [limit]);
    return rows.map(({ document }) => document);
  }

  async deleteBenchmarks(tagPrefix: string) {
    const { rowCount } = await this.query(
      `DELETE FROM qlens_meta.benchmark_results WHERE ${tagPrefix.endsWith(':') ? 'starts_with(tag, $1)' : 'tag = $1'}`,
      [tagPrefix],
    );
    return rowCount ?? 0;
  }

  async listSavedQueries(engine?: DatabaseEngine) {
    const { rows } = await this.query<{ id: string; name: string; engine: DatabaseEngine; query_text: string; created_at: Date }>(
      `SELECT id, name, engine, query_text, created_at FROM qlens_meta.saved_queries ${engine ? 'WHERE engine = $1' : ''} ORDER BY name`,
      engine ? [engine] : [],
    );
    return rows.map((row) => ({ id: Number(row.id), name: row.name, engine: row.engine, query: row.query_text, createdAt: row.created_at.toISOString() }));
  }

  async saveQuery({ name, engine, query }: Omit<SavedQuery, 'id' | 'createdAt'>) {
    try {
      const { rows } = await this.query<{ id: string; created_at: Date }>(
        'INSERT INTO qlens_meta.saved_queries (name, engine, query_text) VALUES ($1, $2, $3) RETURNING id, created_at',
        [name, engine, query],
      );
      const row = rows[0] as { id: string; created_at: Date };
      return { id: Number(row.id), name, engine, query, createdAt: row.created_at.toISOString() };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw duplicateName(name);
      throw error;
    }
  }

  async deleteSavedQuery(id: number) {
    const { rowCount } = await this.query('DELETE FROM qlens_meta.saved_queries WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }

  async addSample({ engine, at, sample }: StoredSample) {
    await this.query('INSERT INTO qlens_meta.monitoring_samples (engine, sampled_at, sample) VALUES ($1, $2, $3)', [engine, at, JSON.stringify(sample)]);
  }

  async listSamples(engine: DatabaseEngine, since: Date) {
    const { rows } = await this.query<{ sampled_at: Date; sample: Record<string, unknown> }>(
      'SELECT sampled_at, sample FROM qlens_meta.monitoring_samples WHERE engine = $1 AND sampled_at >= $2 ORDER BY sampled_at',
      [engine, since],
    );
    return rows.map((row) => ({ engine, at: row.sampled_at.toISOString(), sample: row.sample }));
  }

  async pruneSamples(before: Date) {
    await this.query('DELETE FROM qlens_meta.monitoring_samples WHERE sampled_at < $1', [before]);
  }

  close() {
    return this.pool.end();
  }
}
