import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { MongoDbAdapter } from '../adapters/mongodb/mongodb-adapter.js';
import type { PostgresAdapter } from '../adapters/postgres/postgres-adapter.js';
import { compareBenchmarks } from '../benchmark/comparison.js';
import { fingerprint } from '../benchmark/fingerprint.js';
import { summarize } from '../benchmark/statistics.js';
import { MemoryMetadataStore } from '../metadata/memory-metadata-store.js';
import { tagMatches, withoutRaw, type MetadataStore } from '../metadata/metadata-store.js';
import { readPlan } from '../plans/read-plan.js';
import type { Benchmark, BenchmarkConfig, BenchmarkLimits, Comparison, DatasetSize, Run, WorkDone } from '../types/benchmark.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { ExecutionPlan } from '../types/plan.js';
import { AppError } from '../utils/app-error.js';
import { ExclusiveActivity } from '../utils/exclusive-activity.js';
import { logger } from '../utils/logger.js';
import { parseMongoCommand } from '../validators/mongo-command.validator.js';
import type { HistoryService } from './history.service.js';
import type { QueryService } from './query.service.js';
import type { SchemaService } from './schema.service.js';

export const BENCHMARK_LIMITS = {
  warmupRuns: { min: 0, max: 20, default: 3 },
  measuredRuns: { min: 5, max: 100, default: 20 },
  timeoutMs: { min: 100, max: 30_000, default: 10_000 },
  /** A whole benchmark, profiling and fingerprint included, stops after this. */
  totalMs: 180_000,
  /** Application-observed runs read the whole result, so it must fit within these. */
  resultRows: 10_000,
  /** How many finished benchmarks the server keeps, for comparing. */
  kept: 20,
} as const satisfies BenchmarkLimits;

const notFound = () => new AppError(404, 'BENCHMARK_NOT_FOUND', 'No benchmark with this ID. It may have been deleted.');

/** The demo dataset's sizes, by their exact number of orders. */
const SIZES: Record<number, DatasetSize> = { 10_000: 'small', 100_000: 'medium', 500_000: 'large' };

interface BenchmarkAdapters {
  postgres: Pick<PostgresAdapter, 'runQuery' | 'measure' | 'checkHealth'>;
  mongodb: Pick<MongoDbAdapter, 'runCommand' | 'explain' | 'checkHealth'>;
}

interface Job {
  benchmark: Benchmark;
  cancelled: boolean;
}

/**
 * Runs one benchmark at a time, in the background, and keeps the results for comparison.
 * Runs are strictly sequential, so they never compete with each other. A benchmark holds
 * the same lock as index changes, so the plan cannot change while it runs.
 */
export class BenchmarkService {
  private readonly jobs = new Map<string, Job>();

  constructor(
    private readonly adapters: BenchmarkAdapters,
    private readonly queryService: Pick<QueryService, 'explain'>,
    private readonly schemaService: Pick<SchemaService, 'getSchema'>,
    private readonly activity: ExclusiveActivity,
    /** Finished benchmarks are kept here, and found here after a restart. */
    private readonly store: MetadataStore = new MemoryMetadataStore(),
    private readonly history?: Pick<HistoryService, 'recordBenchmark'>,
  ) {}

  /** Starts a benchmark and returns at once. Poll get() for progress. */
  start(config: BenchmarkConfig): Benchmark {
    const release = this.activity.acquire('a benchmark');
    const benchmark: Benchmark = {
      id: randomUUID(),
      status: 'running',
      progress: { phase: 'checking', completed: 0, total: config.warmupRuns + config.measuredRuns },
      error: null,
      config,
      environment: { databaseVersion: null, dataset: null, indexes: [], startedAt: new Date().toISOString(), finishedAt: null },
      resolutionMs: config.engine === 'mongodb' && config.measurement === 'database' ? 1 : 0.001,
      plan: null,
      work: null,
      runs: [],
      statistics: null,
      fingerprint: null,
    };
    const job: Job = { benchmark, cancelled: false };
    this.remember(job);
    logger.info('Benchmark started', { benchmarkId: benchmark.id, engine: config.engine, measurement: config.measurement });

    void this.execute(job)
      .then(() => {
        benchmark.status = job.cancelled ? 'cancelled' : 'done';
        logger.info('Benchmark finished', { benchmarkId: benchmark.id, status: benchmark.status, medianMs: benchmark.statistics?.medianMs });
      })
      .catch((error: unknown) => {
        benchmark.status = 'failed';
        benchmark.error =
          error instanceof AppError ? { code: error.code, message: error.message } : { code: 'BENCHMARK_FAILED', message: String(error) };
        logger.warn('Benchmark failed', { benchmarkId: benchmark.id, errorCode: benchmark.error.code });
      })
      .finally(() => {
        benchmark.environment.finishedAt = new Date().toISOString();
        benchmark.progress.phase = 'finished';
        release();
        void this.persist(benchmark);
      });
    return benchmark;
  }

  /** A benchmark from memory: running or recent. */
  get(id: string): Benchmark {
    const job = this.jobs.get(id);
    if (!job) throw notFound();
    return job.benchmark;
  }

  /** A benchmark from memory or, once finished, from the metadata store. */
  async find(id: string): Promise<Benchmark> {
    const job = this.jobs.get(id);
    if (job) return job.benchmark;
    const stored = await this.store.getBenchmark(id);
    if (!stored) throw notFound();
    return stored;
  }

  /** Running ones from memory, then stored ones, newest first, each once. */
  async list(options: { tag?: string; limit?: number } = {}): Promise<Benchmark[]> {
    const limit = options.limit ?? 50;
    const running = [...this.jobs.values()]
      .map(({ benchmark }) => benchmark)
      .filter((benchmark) => !options.tag || tagMatches(benchmark.config.tag, options.tag))
      .reverse();
    let stored: Benchmark[] = [];
    try {
      stored = await this.store.listBenchmarks({ ...(options.tag ? { tag: options.tag } : {}), limit });
    } catch (error) {
      logger.warn('Stored benchmarks not available', { reason: (error as Error).message });
    }
    const seen = new Set(running.map(({ id }) => id));
    return [...running, ...stored.filter(({ id }) => !seen.has(id))].slice(0, limit);
  }

  /** Deletes stored benchmarks by tag, as a Demo Lab reset does. Running ones are left alone. */
  async deleteTagged(tag: string): Promise<number> {
    for (const [id, job] of this.jobs) if (job.benchmark.status !== 'running' && tagMatches(job.benchmark.config.tag, tag)) this.jobs.delete(id);
    return this.store.deleteBenchmarks(tag);
  }

  /** The loaded dataset, from the exact number of orders. */
  dataset(engine: DatabaseEngine, timeoutMs = 10_000) {
    return this.detectDataset(engine, timeoutMs);
  }

  private async persist(benchmark: Benchmark): Promise<void> {
    try {
      await this.store.saveBenchmark(withoutRaw(benchmark));
      await this.history?.recordBenchmark(benchmark);
    } catch (error) {
      logger.warn('Benchmark not stored', { benchmarkId: benchmark.id, reason: (error as Error).message });
    }
  }

  /** Stops after the run in progress. Measurements so far are kept, but not summarized. */
  cancel(id: string): Benchmark {
    const job = this.jobs.get(id);
    if (!job) return this.get(id);
    job.cancelled = true;
    return job.benchmark;
  }

  async compare(beforeId: string, afterId: string): Promise<Comparison> {
    return compareBenchmarks(await this.find(beforeId), await this.find(afterId));
  }

  private remember(job: Job): void {
    this.jobs.set(job.benchmark.id, job);
    for (const [id, { benchmark }] of this.jobs) {
      if (this.jobs.size <= BENCHMARK_LIMITS.kept) break;
      if (benchmark.status !== 'running') this.jobs.delete(id);
    }
  }

  private async execute(job: Job): Promise<void> {
    const { benchmark } = job;
    const { config } = benchmark;
    const deadline = performance.now() + BENCHMARK_LIMITS.totalMs;

    // 1. The environment: database version and dataset, which must be what was asked for.
    const health = await this.adapters[config.engine].checkHealth();
    if (health.status !== 'up') throw new AppError(503, 'DATABASE_UNAVAILABLE', health.error.message);
    benchmark.environment.databaseVersion = health.version;
    const dataset = await this.detectDataset(config.engine, config.timeoutMs);
    benchmark.environment.dataset = dataset;
    if (dataset.size !== config.dataset) {
      throw new AppError(
        409,
        'DATASET_MISMATCH',
        `The loaded dataset has ${dataset.orders.toLocaleString('en-US')} orders (${dataset.size}), not the ${config.dataset} one. Run npm run db:seed ${config.dataset}${config.engine === 'postgres' ? ' postgres' : ' mongodb'}, then start again.`,
      );
    }

    // 2. One profiled run. It also validates the query, exactly as the Plan tab does.
    benchmark.progress.phase = 'profiling';
    const profile = await this.queryService.explain(config.engine, config.query, 'actual', config.timeoutMs);
    benchmark.plan = profile.plan;
    benchmark.work = workDone(profile.plan);
    benchmark.environment.indexes = await this.indexesFor(config.engine, profile.plan);
    const estimate = (profile.databaseDurationMs ?? profile.applicationDurationMs) * (config.warmupRuns + config.measuredRuns);
    if (estimate > BENCHMARK_LIMITS.totalMs) {
      throw new AppError(
        422,
        'BENCHMARK_TOO_LONG',
        `One run took about ${Math.round(profile.databaseDurationMs ?? profile.applicationDurationMs)} ms, so ${config.warmupRuns + config.measuredRuns} runs would exceed the limit of ${BENCHMARK_LIMITS.totalMs / 1000} s. Use fewer runs.`,
      );
    }

    // 3. Warm-up runs, then measured runs, strictly one after another.
    const runOnce = this.runner(config);
    for (const phase of ['warmup', 'measured'] as const) {
      benchmark.progress.phase = phase === 'warmup' ? 'warmup' : 'measuring';
      const count = phase === 'warmup' ? config.warmupRuns : config.measuredRuns;
      for (let number = 1; number <= count; number += 1) {
        if (job.cancelled) return;
        if (performance.now() > deadline) {
          throw new AppError(504, 'BENCHMARK_TIME_LIMIT', `The benchmark passed its limit of ${BENCHMARK_LIMITS.totalMs / 1000} s and was stopped.`);
        }
        const startedAt = new Date().toISOString();
        const measurement = await runOnce();
        benchmark.runs.push({ number, phase, startedAt, ...measurement });
        benchmark.progress.completed += 1;
      }
    }

    benchmark.statistics = summarize(benchmark.runs.filter(({ phase }) => phase === 'measured').map(({ durationMs }) => durationMs));

    // 4. A fingerprint of the result, to check later that a rewrite returns the same rows.
    benchmark.progress.phase = 'fingerprinting';
    benchmark.fingerprint = await this.fingerprint(config);
  }

  /** One measured execution, as configured. Never mixes the two kinds of duration. */
  private runner(config: BenchmarkConfig): () => Promise<Omit<Run, 'number' | 'phase' | 'startedAt'>> {
    const none = { planningTimeMs: null, sharedHit: null, sharedRead: null };
    const limits = { maxRows: BENCHMARK_LIMITS.resultRows, timeoutMs: config.timeoutMs };

    if (config.engine === 'postgres') {
      const { postgres } = this.adapters;
      if (config.measurement === 'database') {
        return async () => {
          const { executionTimeMs, ...rest } = await postgres.measure(config.query, config.timeoutMs);
          return { durationMs: executionTimeMs, ...rest };
        };
      }
      return async () => {
        const result = await postgres.runQuery(config.query, limits);
        if (result.truncated) throw tooLarge();
        return { durationMs: result.durationMs, ...none };
      };
    }

    const { mongodb } = this.adapters;
    const command = parseMongoCommand(config.query);
    if (config.measurement === 'database') {
      return async () => {
        const { raw } = await mongodb.explain(command, 'actual', config.timeoutMs);
        const time = readPlan('mongodb', raw, 'actual').summary.executionTimeMs;
        if (time === null) throw new AppError(502, 'NO_DATABASE_TIME', 'MongoDB did not report executionTimeMillis.');
        return { durationMs: time, ...none };
      };
    }
    return async () => {
      const result = await mongodb.runCommand(command, limits);
      if (result.truncated) throw tooLarge();
      return { durationMs: result.durationMs, ...none };
    };
  }

  private async fingerprint(config: BenchmarkConfig) {
    const limits = { maxRows: BENCHMARK_LIMITS.resultRows, timeoutMs: config.timeoutMs };
    if (config.engine === 'postgres') {
      const result = await this.adapters.postgres.runQuery(config.query, limits);
      return fingerprint(result.rows, result.columns.map(({ name }) => name), result.truncated);
    }
    const result = await this.adapters.mongodb.runCommand(parseMongoCommand(config.query), limits);
    return fingerprint(result.documents, null, result.truncated);
  }

  private async detectDataset(engine: DatabaseEngine, timeoutMs: number): Promise<{ size: DatasetSize | 'custom'; orders: number }> {
    const limits = { maxRows: 1, timeoutMs };
    let orders: number;
    if (engine === 'postgres') {
      const { rows } = await this.adapters.postgres.runQuery('SELECT count(*) FROM shop.orders', limits);
      orders = Number(rows[0]?.[0]);
    } else {
      const { documents } = await this.adapters.mongodb.runCommand(parseMongoCommand('{"countDocuments":"orders"}'), limits);
      orders = Number(documents[0]?.count);
    }
    return { size: SIZES[orders] ?? 'custom', orders };
  }

  private async indexesFor(engine: DatabaseEngine, plan: ExecutionPlan) {
    const relations = new Set(plan.nodes.map(({ relation }) => relation).filter(Boolean));
    const schema = await this.schemaService.getSchema(engine, false);
    if (schema.engine === 'postgres') {
      return schema.tables
        .filter(({ schema: name, name: table }) => name === 'shop' && relations.has(table))
        .flatMap(({ name: target, indexes }) => indexes.map(({ name, definition }) => ({ target, name, definition })));
    }
    return schema.collections
      .filter(({ name }) => relations.has(name))
      .flatMap(({ name: target, indexes }) => indexes.map(({ name, keys }) => ({ target, name, definition: JSON.stringify(keys) })));
  }
}

const tooLarge = () =>
  new AppError(
    422,
    'RESULT_TOO_LARGE_TO_BENCHMARK',
    `The result has more than ${BENCHMARK_LIMITS.resultRows.toLocaleString('en-US')} rows, or more than 5 MB. Application-observed time must read the whole result, so add a LIMIT, or measure database-reported time.`,
  );

/** What the profiled run read, from its plan. */
export function workDone(plan: ExecutionPlan): WorkDone {
  if (plan.engine === 'mongodb') {
    return { rowsRead: null, docsExamined: plan.summary.totalDocsExamined, keysExamined: plan.summary.totalKeysExamined, sharedHit: null, sharedRead: null };
  }
  let rowsRead: number | null = null;
  for (const node of plan.nodes) {
    if (!node.relation || !node.actual) continue;
    const removed = node.rowsRemoved.reduce((sum, { total }) => sum + total, 0);
    rowsRead = (rowsRead ?? 0) + node.actual.totalRows + removed;
  }
  return {
    rowsRead,
    docsExamined: null,
    keysExamined: null,
    sharedHit: plan.summary.buffers?.sharedHit ?? null,
    sharedRead: plan.summary.buffers?.sharedRead ?? null,
  };
}
