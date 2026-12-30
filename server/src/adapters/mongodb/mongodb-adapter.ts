import { performance } from 'node:perf_hooks';
import { MongoClient, type Db } from 'mongodb';
import type { DatabaseHealth, PoolUsage } from '../../types/health.js';
import type { MongoCommand } from '../../types/mongo-command.js';
import type { AdapterResult, MongoDocuments, QueryLimits } from '../../types/query.js';
import type { PlanMode } from '../../types/plan.js';
import type { MongoCollection } from '../../types/schema.js';
import { logger } from '../../utils/logger.js';
import type { DatabaseAdapter } from '../database-adapter.js';
import { describeMongoError, toQueryError } from './mongodb-errors.js';
import { explainMongoCommand } from './explain-runner.js';
import { runMongoCommand } from './query-runner.js';
import { readMongoCollections } from './schema-reader.js';

export interface MongoConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  poolMax: number;
  timeoutMs: number;
}

export class MongoDbAdapter implements DatabaseAdapter {
  readonly engine = 'mongodb';
  private connection: Promise<MongoClient> | undefined;
  private closed = false;
  // The driver has no pool counters, but it announces every change as an event.
  private usage = { open: 0, inUse: 0 };

  // Creating the adapter opens nothing. The first operation connects.
  constructor(private readonly config: MongoConfig) {}

  async checkHealth(): Promise<DatabaseHealth> {
    const startedAt = performance.now();
    try {
      const db = await this.openDatabase();
      // buildInfo proves the round trip and returns the version, so no separate ping is needed.
      // timeoutMS covers a server that accepted the connection and then stopped replying.
      const info = await db.command({ buildInfo: 1 }, { timeoutMS: this.config.timeoutMs });
      const latencyMs = performance.now() - startedAt;

      return {
        status: 'up',
        engine: this.engine,
        version: String(info.version),
        database: db.databaseName,
        latencyMs,
        pool: this.poolUsage(),
      };
    } catch (error) {
      logger.warn('MongoDB health check failed', { reason: String(error) });
      return {
        status: 'down',
        engine: this.engine,
        error: describeMongoError(error),
        pool: this.poolUsage(),
      };
    }
  }

  async runCommand(command: MongoCommand, limits: QueryLimits): Promise<AdapterResult<MongoDocuments>> {
    return runMongoCommand(await this.openForQuery(limits.timeoutMs), command, limits);
  }

  async explain(command: MongoCommand, mode: PlanMode, timeoutMs: number): Promise<{ raw: unknown; durationMs: number }> {
    return explainMongoCommand(await this.openForQuery(timeoutMs), command, mode, timeoutMs);
  }

  async listCollections(countExactly: boolean): Promise<MongoCollection[]> {
    const { timeoutMs } = this.config;
    const db = await this.openForQuery(timeoutMs);
    try {
      return await readMongoCollections(db, { timeoutMs, countExactly });
    } catch (error) {
      throw toQueryError(error, timeoutMs);
    }
  }

  /** Lends the database to a statistics reader. Commands run as the read-only app user. */
  async withDatabase<T>(work: (db: Db) => Promise<T>, timeoutMs: number): Promise<T> {
    const db = await this.openForQuery(timeoutMs);
    try {
      return await work(db);
    } catch (error) {
      // Permission and support errors are handled by the reader, part by part.
      throw toQueryError(error, timeoutMs);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    // A connection that never opened has nothing to close.
    const client = await this.connection?.catch(() => undefined);
    await client?.close();
  }

  private async openForQuery(timeoutMs: number): Promise<Db> {
    try {
      return await this.openDatabase();
    } catch (error) {
      throw toQueryError(error, timeoutMs);
    }
  }

  private async openDatabase(): Promise<Db> {
    // Requests that arrive together share one attempt. A failed attempt is forgotten, so the
    // next request tries again.
    this.connection ??= this.connect().catch((error: unknown) => {
      this.connection = undefined;
      throw error;
    });
    return (await this.connection).db(this.config.database);
  }

  /**
   * Once connected, the driver survives outages by itself. But if the very first connection
   * fails, the client stays closed for good and every later call reports "Topology is
   * closed". So each attempt uses a new client, and QLens can start before MongoDB does.
   */
  private async connect(): Promise<MongoClient> {
    if (this.closed) throw new Error('The MongoDB adapter is closed');

    const { host, port, user, password, database, poolMax, timeoutMs } = this.config;
    const client = new MongoClient(`mongodb://${host}:${port}`, {
      auth: { username: user, password },
      // The user is stored in the application database, not in "admin".
      authSource: database,
      maxPoolSize: poolMax,
      serverSelectionTimeoutMS: timeoutMs,
      connectTimeoutMS: timeoutMs,
      // One standalone server, so skip replica set discovery.
      directConnection: true,
      appName: 'qlens',
    });

    const usage = { open: 0, inUse: 0 };
    this.usage = usage;
    client.on('connectionCreated', () => (usage.open += 1));
    client.on('connectionClosed', () => (usage.open -= 1));
    client.on('connectionCheckedOut', () => (usage.inUse += 1));
    client.on('connectionCheckedIn', () => (usage.inUse -= 1));

    try {
      return await client.connect();
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  }

  private poolUsage(): PoolUsage {
    return { ...this.usage, max: this.config.poolMax };
  }
}
