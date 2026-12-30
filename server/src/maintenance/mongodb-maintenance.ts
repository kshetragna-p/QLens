import { performance } from 'node:perf_hooks';
import { MongoClient, MongoServerError, type Db, type Document, type ObjectId } from 'mongodb';
import { mongoKeyPattern } from '../advisor/index-spec.js';
import { toQueryError } from '../adapters/mongodb/mongodb-errors.js';
import { DEMO_COLLECTIONS } from '../config/demo-dataset.js';
import type { IndexChange, IndexColumnSpec } from '../types/advisor.js';
import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';
import { REMOVED_OUTSIDE_QLENS, type CreatePlan, type DropPlan, type IndexMaintenance, type InspectedIndex } from './index-maintenance.js';
import type { MaintenanceConfig } from './postgres-maintenance.js';

const BUILD_TIMEOUT_MS = 120_000;
const NOT_READY = 'The maintenance user is not set up. Run npm run db:seed once, with MONGO_MAINT_USER and MONGO_MAINT_PASSWORD in .env.';
// https://www.mongodb.com/docs/manual/reference/error-codes/
const AUTHENTICATION_FAILED = 18;
const UNAUTHORIZED = 13;

interface ChangeDocument {
  _id?: ObjectId;
  action: 'create' | 'drop';
  indexName: string;
  target: string;
  columns: IndexColumnSpec[];
  command: string;
  succeeded: boolean;
  errorMessage: string | null;
  durationMs: number | null;
  changedAt: Date;
}

/**
 * Signed in as a user whose role allows only creating, dropping and listing indexes in the
 * shop, and reading and adding to the change log. It cannot read or change documents.
 */
export class MongoMaintenance implements IndexMaintenance {
  private connection: Promise<MongoClient> | undefined;
  private client: MongoClient | undefined;

  constructor(private readonly config: MaintenanceConfig) {}

  async listIndexes(): Promise<InspectedIndex[]> {
    return this.run(this.config.timeoutMs, async (shop) => {
      const existing = new Set((await shop.listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name));
      const result: InspectedIndex[] = [];
      for (const target of DEMO_COLLECTIONS.filter((name) => existing.has(name))) {
        const indexes = (await shop.collection(target).listIndexes().toArray()) as Document[];
        for (const index of indexes) result.push(inspect(target, index));
      }
      return result;
    });
  }

  async readChanges(limit: number): Promise<IndexChange[]> {
    return this.run(this.config.timeoutMs, async () => {
      const documents = await this.log().find({}).sort({ _id: -1 }).limit(limit).toArray();
      return documents.map(toChange);
    });
  }

  async createdByQLens(): Promise<Map<string, IndexColumnSpec[]>> {
    return this.run(this.config.timeoutMs, async () => {
      const last = await this.log()
        .aggregate<{ _id: { target: string; name: string }; action: string; columns: IndexColumnSpec[] }>([
          { $match: { succeeded: true } },
          { $sort: { _id: 1 } },
          { $group: { _id: { target: '$target', name: '$indexName' }, action: { $last: '$action' }, columns: { $last: '$columns' } } },
        ])
        .toArray();
      return new Map(last.filter(({ action }) => action === 'create').map(({ _id, columns }) => [`${_id.target}/${_id.name}`, columns]));
    });
  }

  async recordRemoved(target: string, name: string, columns: IndexColumnSpec[]): Promise<void> {
    await this.run(this.config.timeoutMs, async () => {
      const document: ChangeDocument = {
        action: 'drop', indexName: name, target, columns, command: REMOVED_OUTSIDE_QLENS,
        succeeded: true, errorMessage: null, durationMs: null, changedAt: new Date(),
      };
      await this.log().insertOne(document);
    });
  }

  async createIndex(plan: CreatePlan): Promise<IndexChange> {
    return this.change('create', plan, async (shop) => {
      await shop.collection(plan.target).createIndex(mongoKeyPattern(plan.columns), { name: plan.name, timeoutMS: BUILD_TIMEOUT_MS });
    });
  }

  async dropIndex(plan: DropPlan): Promise<IndexChange> {
    return this.change('drop', plan, async (shop) => {
      // MongoDB has no transactions for index changes, so this check and the drop are two
      // steps. Only the maintenance user can change indexes, and changes run one at a time.
      const indexes = (await shop.collection(plan.target).listIndexes().toArray()) as Document[];
      const found = indexes.find(({ name }) => name === plan.name);
      if (!found) throw new AppError(404, 'INDEX_NOT_FOUND', `${plan.target} has no index called ${plan.name}.`);
      const reason = protectedMongoIndex(inspect(plan.target, found));
      if (reason) throw new AppError(403, 'INDEX_PROTECTED', reason);
      await shop.collection(plan.target).dropIndex(plan.name, { timeoutMS: BUILD_TIMEOUT_MS });
    });
  }

  async close(): Promise<void> {
    const client = await this.connection?.catch(() => undefined);
    await client?.close();
  }

  private async change(action: 'create' | 'drop', plan: CreatePlan | DropPlan, work: (shop: Db) => Promise<void>): Promise<IndexChange> {
    return this.run(BUILD_TIMEOUT_MS, async (shop) => {
      const startedAt = performance.now();
      try {
        await work(shop);
      } catch (error) {
        if (!(error instanceof AppError)) {
          await this.record(action, plan, error instanceof Error ? error.message : String(error), performance.now() - startedAt).catch((recordError: unknown) =>
            logger.warn('Could not record a failed index change', { reason: String(recordError) }),
          );
        }
        throw error;
      }
      return this.record(action, plan, null, performance.now() - startedAt);
    });
  }

  private async record(action: 'create' | 'drop', plan: CreatePlan | DropPlan, errorMessage: string | null, durationMs: number): Promise<IndexChange> {
    const document: ChangeDocument = {
      action,
      indexName: plan.name,
      target: plan.target,
      columns: plan.columns,
      command: plan.command,
      succeeded: errorMessage === null,
      errorMessage,
      durationMs,
      changedAt: new Date(),
    };
    const { insertedId } = await this.log().insertOne(document);
    return toChange({ ...document, _id: insertedId });
  }

  private log() {
    if (!this.client) throw new Error('Not connected');
    return this.client.db(`${this.config.database}_meta`).collection<ChangeDocument>('index_changes');
  }

  private async run<T>(timeoutMs: number, work: (shop: Db) => Promise<T>): Promise<T> {
    try {
      this.connection ??= this.connect().catch((error: unknown) => {
        this.connection = undefined;
        throw error;
      });
      this.client = await this.connection;
      return await work(this.client.db(this.config.database));
    } catch (error) {
      if (error instanceof MongoServerError && (error.code === AUTHENTICATION_FAILED || error.code === UNAUTHORIZED)) {
        throw new AppError(503, 'INDEX_CONTROLS_NOT_READY', `${NOT_READY} MongoDB said: ${error.message}`);
      }
      throw toQueryError(error, timeoutMs);
    }
  }

  private async connect(): Promise<MongoClient> {
    const { host, port, user, password, timeoutMs } = this.config;
    // The maintenance user and its role are defined in "admin", because the role spans the
    // shop database and QLens's own.
    const client = new MongoClient(`mongodb://${host}:${port}`, {
      auth: { username: user, password },
      authSource: 'admin',
      maxPoolSize: 2,
      serverSelectionTimeoutMS: timeoutMs,
      connectTimeoutMS: timeoutMs,
      directConnection: true,
      appName: 'qlens-maintenance',
    });
    try {
      return await client.connect();
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  }
}

function inspect(target: string, index: Document): InspectedIndex {
  return {
    target,
    name: String(index.name),
    definition: JSON.stringify(index.key),
    primary: index.name === '_id_',
    unique: index.unique === true,
    usedByConstraint: false,
    comment: null,
    columns: keyColumns(index),
  };
}

/** Ascending and descending fields only; null for text, hashed, partial or sparse indexes. */
function keyColumns(index: Document): IndexColumnSpec[] | null {
  if (index.partialFilterExpression !== undefined || index.sparse === true) return null;
  const columns: IndexColumnSpec[] = [];
  for (const [name, direction] of Object.entries(index.key as Record<string, unknown>)) {
    if (direction !== 1 && direction !== -1) return null;
    columns.push({ name, order: direction === -1 ? 'desc' : 'asc' });
  }
  return columns;
}

export function protectedMongoIndex(index: InspectedIndex): string | null {
  if (index.primary) return 'The _id index is required by MongoDB and cannot be dropped.';
  if (index.unique) return `${index.name} is unique: it enforces a rule on the data, not just speed.`;
  return null;
}

function toChange(document: ChangeDocument): IndexChange {
  return {
    id: String(document._id),
    action: document.action,
    indexName: document.indexName,
    target: document.target,
    columns: document.columns,
    command: document.command,
    succeeded: document.succeeded,
    errorMessage: document.errorMessage,
    durationMs: document.durationMs,
    changedAt: document.changedAt.toISOString(),
  };
}
