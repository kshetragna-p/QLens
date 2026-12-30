import { randomUUID } from 'node:crypto';
import { planForStorage, type MetadataStore } from '../metadata/metadata-store.js';
import type { Benchmark } from '../types/benchmark.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { HistoryAction, HistoryEntry, HistoryFilter, HistoryMetrics, HistoryPage, SavedQuery } from '../types/history.js';
import type { ExecutionPlan, PlanMode, PlanResult } from '../types/plan.js';
import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';

/** The most history entries kept. Older ones are deleted, with their plans. */
export const HISTORY_RETENTION = 10_000;
/** Long enough for any real query. The API refuses longer ones anyway. */
export const HISTORY_QUERY_CHARS = 20_000;
const PRUNE_EVERY = 100;

interface Outcome {
  queryId?: string;
  applicationDurationMs?: number;
  databaseDurationMs?: number | null;
  rowCount?: number;
  truncated?: boolean;
  plan?: ExecutionPlan;
  recommendations?: unknown[];
}

function pickPlan({ queryId, engine, executedAt, applicationDurationMs, databaseDurationMs, mode, plan }: PlanResult): PlanResult {
  return { queryId, engine, executedAt, applicationDurationMs, databaseDurationMs, mode, plan };
}

/** The numbers worth keeping from a plan. Missing values stay missing, never zero. */
export function planMetrics(plan: ExecutionPlan): HistoryMetrics {
  const warnings = plan.diagnostics.filter(({ severity }) => severity === 'warning').length;
  if (plan.engine === 'postgres') {
    const { summary } = plan;
    return {
      planningTimeMs: summary.planningTimeMs,
      executionTimeMs: summary.executionTimeMs,
      totalCost: summary.totalCost,
      estimatedRows: summary.estimatedRows,
      actualRows: summary.actualRows,
      sharedHit: summary.buffers?.sharedHit ?? null,
      sharedRead: summary.buffers?.sharedRead ?? null,
      steps: plan.nodes.length,
      warnings,
    };
  }
  const { summary } = plan;
  return {
    executionTimeMs: summary.executionTimeMs,
    nReturned: summary.nReturned,
    docsExamined: summary.totalDocsExamined,
    keysExamined: summary.totalKeysExamined,
    steps: plan.nodes.length,
    warnings,
  };
}

/**
 * Records every run, explain, analysis and benchmark made through the API, with the numbers
 * the response carried and, for plans, the plan itself. Never the rows a query returned.
 * A failure to record is logged and does not fail the request: the user's query matters more.
 */
export class HistoryService {
  private writes = 0;

  constructor(
    private readonly store: MetadataStore,
    private readonly now: () => Date = () => new Date(),
    private readonly retention = HISTORY_RETENTION,
  ) {}

  get storage(): MetadataStore['kind'] {
    return this.store.kind;
  }

  /** Runs the work and records how it went, whatever the outcome. Errors are passed on. */
  async track<T extends Outcome>(engine: DatabaseEngine, action: HistoryAction, mode: PlanMode | null, query: string, work: () => Promise<T>): Promise<T> {
    const at = this.now().toISOString();
    const base = { engine, action, mode, query: query.slice(0, HISTORY_QUERY_CHARS), at, benchmarkId: null };
    let result: T;
    try {
      result = await work();
    } catch (error) {
      const execution = error instanceof AppError ? error.execution : undefined;
      await this.write(
        {
          ...base,
          id: execution?.queryId ?? randomUUID(),
          status: 'failed',
          durationMs: execution?.applicationDurationMs ?? null,
          durationMeasurement: execution ? 'application' : null,
          databaseDurationMs: null,
          rowCount: null,
          truncated: false,
          metrics: {},
          hasPlan: false,
          error: error instanceof AppError ? { code: error.code, message: error.message } : { code: 'INTERNAL_ERROR', message: 'Something went wrong on the server.' },
        },
        null,
      );
      throw error;
    }

    const metrics: HistoryMetrics = result.plan ? planMetrics(result.plan) : {};
    if (result.recommendations) metrics.recommendations = result.recommendations.length;
    // Only the plan with its execution details: an analysis's advice can be recomputed from it.
    const plan = result.plan ? planForStorage(pickPlan(result as unknown as PlanResult)) : null;
    await this.write(
      {
        ...base,
        id: result.queryId ?? randomUUID(),
        status: 'succeeded',
        durationMs: result.applicationDurationMs ?? null,
        durationMeasurement: result.applicationDurationMs === undefined ? null : 'application',
        databaseDurationMs: result.databaseDurationMs ?? null,
        rowCount: result.rowCount ?? null,
        truncated: result.truncated ?? false,
        metrics,
        hasPlan: plan !== null,
        error: null,
      },
      plan,
    );
    return result;
  }

  /** A finished benchmark, as one entry: its median, in its own kind of time. */
  async recordBenchmark(benchmark: Benchmark): Promise<void> {
    const { config, statistics } = benchmark;
    const metrics: HistoryMetrics = { measuredRuns: config.measuredRuns, warmupRuns: config.warmupRuns };
    if (statistics) {
      Object.assign(metrics, { medianMs: statistics.medianMs, p95Ms: statistics.p95Ms, meanMs: statistics.meanMs, minMs: statistics.minMs, maxMs: statistics.maxMs });
    }
    await this.write(
      {
        id: randomUUID(),
        engine: config.engine,
        action: 'benchmark',
        mode: null,
        query: config.query.slice(0, HISTORY_QUERY_CHARS),
        status: benchmark.status === 'done' ? 'succeeded' : benchmark.status === 'cancelled' ? 'cancelled' : 'failed',
        at: benchmark.environment.startedAt,
        durationMs: statistics?.medianMs ?? null,
        durationMeasurement: statistics ? config.measurement : null,
        databaseDurationMs: config.measurement === 'database' ? (statistics?.medianMs ?? null) : null,
        rowCount: benchmark.fingerprint?.rowCount ?? null,
        truncated: benchmark.fingerprint?.truncated ?? false,
        metrics,
        error: benchmark.error,
        hasPlan: false,
        benchmarkId: benchmark.id,
      },
      null,
    );
  }

  private async write(entry: HistoryEntry, plan: PlanResult | null): Promise<void> {
    try {
      await this.store.addHistory(entry, plan);
      this.writes += 1;
      if (this.writes % PRUNE_EVERY === 0) await this.store.pruneHistory(this.retention);
    } catch (error) {
      logger.warn('Query history not recorded', { reason: (error as Error).message, queryId: entry.id });
    }
  }

  async list(filter: HistoryFilter): Promise<HistoryPage> {
    const { entries, total } = await this.store.listHistory(filter);
    return { entries, total, limit: filter.limit, offset: filter.offset, storage: this.store.kind, retention: this.retention };
  }

  async get(id: string): Promise<HistoryEntry> {
    const entry = await this.store.getHistory(id);
    if (!entry) throw new AppError(404, 'HISTORY_NOT_FOUND', 'No history entry with this ID. It may have been deleted.');
    return entry;
  }

  async plan(id: string): Promise<PlanResult> {
    const plan = await this.store.getPlan(id);
    if (!plan) throw new AppError(404, 'PLAN_NOT_FOUND', 'No plan was kept for this history entry.');
    return plan;
  }

  async delete(id: string): Promise<void> {
    if (!(await this.store.deleteHistory(id))) throw new AppError(404, 'HISTORY_NOT_FOUND', 'No history entry with this ID. It may have been deleted.');
  }

  clear(engine?: DatabaseEngine): Promise<number> {
    return this.store.clearHistory(engine);
  }

  listSaved(engine?: DatabaseEngine): Promise<SavedQuery[]> {
    return this.store.listSavedQueries(engine);
  }

  save(query: Omit<SavedQuery, 'id' | 'createdAt'>): Promise<SavedQuery> {
    return this.store.saveQuery(query);
  }

  async deleteSaved(id: number): Promise<void> {
    if (!(await this.store.deleteSavedQuery(id))) throw new AppError(404, 'SAVED_QUERY_NOT_FOUND', 'No saved query with this ID.');
  }
}
