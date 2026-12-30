import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { MongoDbAdapter } from '../adapters/mongodb/mongodb-adapter.js';
import type { PostgresAdapter } from '../adapters/postgres/postgres-adapter.js';
import type { DatabaseEngine } from '../types/engine.js';
import type {
  AdapterResult,
  MongoDocuments,
  PostgresRows,
  QueryExecution,
  QueryLimits,
  QueryResult,
} from '../types/query.js';
import { readPlan } from '../plans/read-plan.js';
import type { PlanMode, PlanResult } from '../types/plan.js';
import { AppError, UnsupportedQueryError } from '../utils/app-error.js';
import { ConcurrencyLimiter } from '../utils/concurrency-limiter.js';
import { logger } from '../utils/logger.js';
import { parseMongoCommand } from '../validators/mongo-command.validator.js';
import { checkSqlStatement } from '../validators/sql-statement.validator.js';
import { explainPrefix } from '../adapters/postgres/explain-runner.js';

/** Only the methods this service uses, so a test can supply a small fake. */
interface QueryAdapters {
  postgres: Pick<PostgresAdapter, 'runQuery'> & Partial<Pick<PostgresAdapter, 'explain'>>;
  mongodb: Pick<MongoDbAdapter, 'runCommand'> & Partial<Pick<MongoDbAdapter, 'explain'>>;
}

/** Smaller than the default pool of 10, which leaves connections for health and schema. */
const DEFAULT_MAX_CONCURRENT = 5;

/** Validates a query, runs it on the right database and records what happened. */
export class QueryService {
  private readonly limiters: Record<DatabaseEngine, ConcurrencyLimiter>;

  constructor(
    private readonly adapters: QueryAdapters,
    maxConcurrent = DEFAULT_MAX_CONCURRENT,
  ) {
    this.limiters = {
      postgres: new ConcurrencyLimiter(maxConcurrent),
      mongodb: new ConcurrencyLimiter(maxConcurrent),
    };
  }

  async run(engine: DatabaseEngine, query: string, limits: QueryLimits): Promise<QueryResult> {
    const { result, execution } = await this.track(engine, 'Query', () => this.execute(engine, query, limits));
    // The adapter's duration is reported as applicationDurationMs, so it is not sent twice.
    const { durationMs, ...rest } = result;
    const rowCount = rest.engine === 'postgres' ? rest.rows.length : rest.documents.length;
    logger.info('Query finished', { ...execution, outcome: 'success', rowCount, truncated: rest.truncated });
    return { ...execution, rowCount, ...rest };
  }

  /**
   * Returns the database's plan for a query. In actual mode the database runs the query to
   * measure it, so it passes the same checks and limits as an ordinary query.
   */
  async explain(engine: DatabaseEngine, query: string, mode: PlanMode, timeoutMs: number): Promise<PlanResult> {
    const { result, execution } = await this.track(engine, 'Plan', () => this.executeExplain(engine, query, mode, timeoutMs));
    const plan = readPlan(engine, result.raw, mode);
    // The database's own measurement, which only an actual plan has.
    const databaseDurationMs = mode === 'actual' ? plan.summary.executionTimeMs : null;
    logger.info('Plan finished', { ...execution, outcome: 'success', mode, nodes: plan.nodes.length });
    return { ...execution, databaseDurationMs, mode, plan };
  }

  /** Gives an execution its identity and duration, and logs it if it fails. */
  private async track<T extends { durationMs: number }>(
    engine: DatabaseEngine,
    kind: 'Query' | 'Plan',
    work: () => Promise<T>,
  ): Promise<{ result: T; execution: QueryExecution }> {
    const startedAt = performance.now();
    const identity = { queryId: randomUUID(), engine, executedAt: new Date().toISOString() };
    try {
      const result = await work();
      return { result, execution: describeExecution(identity, result.durationMs) };
    } catch (error) {
      const execution = describeExecution(identity, performance.now() - startedAt);
      const errorCode = error instanceof AppError ? error.code : 'UNEXPECTED';
      // The query text is not logged, because it can contain personal data.
      logger.warn(`${kind} failed`, { ...execution, outcome: 'error', errorCode });
      if (error instanceof AppError) error.execution = execution;
      throw error;
    }
  }

  private async executeExplain(engine: DatabaseEngine, query: string, mode: PlanMode, timeoutMs: number) {
    if (engine === 'postgres') {
      const type = await checkSqlStatement(query);
      if (type !== 'SELECT') {
        const advice = type === 'EXPLAIN' ? ' Leave out EXPLAIN: QLens adds it.' : '';
        throw new UnsupportedQueryError(`Only a SELECT can be explained.${advice}`);
      }
      // Checked again as it will be sent, so that wrapping it cannot change what runs.
      if ((await checkSqlStatement(explainPrefix(mode) + query)) !== 'EXPLAIN') {
        throw new UnsupportedQueryError('The query changes meaning when EXPLAIN is added in front of it.');
      }
      const { explain } = this.adapters.postgres;
      if (!explain) throw new Error('This PostgreSQL adapter cannot explain');
      return this.limiters.postgres.run(() => explain.call(this.adapters.postgres, query, mode, timeoutMs));
    }
    const command = parseMongoCommand(query);
    const { explain } = this.adapters.mongodb;
    if (!explain) throw new Error('This MongoDB adapter cannot explain');
    return this.limiters.mongodb.run(() => explain.call(this.adapters.mongodb, command, mode, timeoutMs));
  }

  private async execute(
    engine: DatabaseEngine,
    query: string,
    limits: QueryLimits,
  ): Promise<AdapterResult<PostgresRows | MongoDocuments>> {
    // Validation comes first, so a query that cannot run never takes a slot.
    if (engine === 'postgres') {
      await checkSqlStatement(query);
      return this.limiters.postgres.run(() => this.adapters.postgres.runQuery(query, limits));
    }
    const command = parseMongoCommand(query);
    return this.limiters.mongodb.run(() => this.adapters.mongodb.runCommand(command, limits));
  }
}

type Identity = Pick<QueryExecution, 'queryId' | 'engine' | 'executedAt'>;

function describeExecution(identity: Identity, durationMs: number): QueryExecution {
  const applicationDurationMs = Math.round(durationMs * 1000) / 1000;
  return { ...identity, applicationDurationMs, databaseDurationMs: null };
}
