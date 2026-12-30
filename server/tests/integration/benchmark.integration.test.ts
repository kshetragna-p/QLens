import { MongoClient } from 'mongodb';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoDbAdapter } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { loadEnv } from '../../src/config/env.js';
import { MongoMaintenance } from '../../src/maintenance/mongodb-maintenance.js';
import { PostgresMaintenance } from '../../src/maintenance/postgres-maintenance.js';
import { BenchmarkService } from '../../src/services/benchmark.service.js';
import { IndexManagementService } from '../../src/services/index-management.service.js';
import { QueryService } from '../../src/services/query.service.js';
import { SchemaService } from '../../src/services/schema.service.js';
import type { IndexColumnSpec } from '../../src/types/advisor.js';
import type { Benchmark, BenchmarkConfig, DatasetSize } from '../../src/types/benchmark.js';
import type { DatabaseEngine } from '../../src/types/engine.js';
import { ExclusiveActivity } from '../../src/utils/exclusive-activity.js';

// Needs a seeded dataset (any size) and the maintenance users in .env, like the advisor tests.
// Every index these tests create is dropped again, and their change log entries removed.
const env = loadEnv();
const secret = (name: string) => process.env[name] ?? '';
const shared = { poolMax: 5, timeoutMs: env.HEALTH_TIMEOUT_MS };
const maintenanceConfig = (user: string, password: string, host: string, port: number, database: string) => ({ host, port, database, user, password, timeoutMs: env.HEALTH_TIMEOUT_MS });

const postgres = new PostgresAdapter({ host: env.POSTGRES_HOST, port: env.POSTGRES_PORT, database: env.POSTGRES_DB, user: env.POSTGRES_APP_USER, password: env.POSTGRES_APP_PASSWORD, ...shared });
const mongodb = new MongoDbAdapter({ host: env.MONGO_HOST, port: env.MONGO_PORT, database: env.MONGO_DB, user: env.MONGO_APP_USER, password: env.MONGO_APP_PASSWORD, ...shared });
const maintenance = {
  postgres: new PostgresMaintenance(maintenanceConfig(secret('POSTGRES_MAINT_USER'), secret('POSTGRES_MAINT_PASSWORD'), env.POSTGRES_HOST, env.POSTGRES_PORT, env.POSTGRES_DB)),
  mongodb: new MongoMaintenance(maintenanceConfig(secret('MONGO_MAINT_USER'), secret('MONGO_MAINT_PASSWORD'), env.MONGO_HOST, env.MONGO_PORT, env.MONGO_DB)),
};
const adapters = { postgres, mongodb };
const queryService = new QueryService(adapters);
const schemaService = new SchemaService(adapters);
const activity = new ExclusiveActivity();
const indexes = new IndexManagementService(maintenance, schemaService, Date.now, activity);
const benchmarks = new BenchmarkService(adapters, queryService, schemaService, activity);

const pgAdmin = new pg.Client({ host: env.POSTGRES_HOST, port: env.POSTGRES_PORT, database: env.POSTGRES_DB, user: secret('POSTGRES_ADMIN_USER'), password: secret('POSTGRES_ADMIN_PASSWORD') });
let mongoAdmin: MongoClient | null = null;

let firstPostgresChange = 0;
beforeAll(async () => {
  await pgAdmin.connect();
  const { rows } = await pgAdmin.query<{ next: string }>('SELECT coalesce(max(id), 0) + 1 AS next FROM qlens_meta.index_changes');
  firstPostgresChange = Number(rows[0]?.next);
});

afterAll(async () => {
  const { rows } = await pgAdmin.query<{ name: string }>(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'shop' AND c.relkind = 'i' AND c.relname LIKE 'qlens\\_%'`);
  for (const { name } of rows) await pgAdmin.query(`DROP INDEX shop."${name}"`);
  await pgAdmin.query('DELETE FROM qlens_meta.index_changes WHERE id >= $1', [firstPostgresChange]);
  await pgAdmin.end();
  await mongoAdmin?.close();
  await Promise.all([postgres.close(), mongodb.close(), maintenance.postgres.close(), maintenance.mongodb.close()]);
});

const SIZES: Record<number, DatasetSize> = { 10_000: 'small', 100_000: 'medium', 500_000: 'large' };

async function loadedDataset(engine: DatabaseEngine): Promise<DatasetSize> {
  const orders =
    engine === 'postgres'
      ? Number((await pgAdmin.query<{ count: string }>('SELECT count(*) FROM shop.orders')).rows[0]?.count)
      : await (mongoAdmin as MongoClient).db(env.MONGO_DB).collection('orders').countDocuments();
  const size = SIZES[orders];
  if (!size) throw new Error(`${engine} has ${orders} orders. Seed a dataset with npm run db:seed first.`);
  return size;
}

async function run(config: Omit<BenchmarkConfig, 'dataset' | 'timeoutMs'> & { dataset?: DatasetSize }): Promise<Benchmark> {
  const dataset = config.dataset ?? (await loadedDataset(config.engine));
  const { id } = benchmarks.start({ timeoutMs: 10_000, ...config, dataset });
  for (;;) {
    const benchmark = benchmarks.get(id);
    if (benchmark.status !== 'running') return benchmark;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function createThroughControls(engine: DatabaseEngine, target: string, columns: IndexColumnSpec[]) {
  const prepared = await indexes.prepareCreate({ engine, target, columns });
  return (await indexes.apply(engine, prepared.confirmationToken)).change;
}

async function dropThroughControls(engine: DatabaseEngine, target: string, name: string) {
  const prepared = await indexes.prepareDrop(engine, target, name);
  await indexes.apply(engine, prepared.confirmationToken);
}

const PG_QUERY = 'SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42 ORDER BY ordered_at DESC LIMIT 10';

describe('PostgreSQL: benchmarks on the real database', () => {
  it('measures a real improvement from an index, and explains it', async () => {
    const settings = { engine: 'postgres' as const, query: PG_QUERY, measurement: 'database' as const, warmupRuns: 3, measuredRuns: 15 };
    const before = await run(settings);
    expect(before.status).toBe('done');
    expect(before.environment.databaseVersion).toMatch(/^1[6-9]\./);
    expect(before.runs.filter(({ phase }) => phase === 'measured')).toHaveLength(15);
    expect(before.runs.every(({ planningTimeMs }) => planningTimeMs !== null)).toBe(true);

    const index = await createThroughControls('postgres', 'orders', [{ name: 'customer_id', order: 'asc' }, { name: 'ordered_at', order: 'desc' }]);
    try {
      const after = await run(settings);
      const comparison = await benchmarks.compare(before.id, after.id);

      expect(comparison.verdict).toBe('faster');
      expect(comparison.speedup).toBeGreaterThan(2);
      expect(comparison.percentChange).toBeLessThan(0);
      expect(comparison.differenceMs).toBeCloseTo(comparison.medianAfterMs - comparison.medianBeforeMs, 12);
      expect(comparison.significance.pValue).toBeLessThan(0.05);
      // Parallel Seq Scan on the large dataset.
      expect(comparison.plan.removed.some((step) => step.endsWith('Seq Scan on orders'))).toBe(true);
      expect(comparison.plan.added.some((step) => step.includes(index.indexName))).toBe(true);
      expect(comparison.indexes.added.map(({ name }) => name)).toEqual([index.indexName]);
      expect(comparison.work.after?.rowsRead).toBeLessThan(comparison.work.before?.rowsRead ?? 0);
      expect(comparison.equivalence.status).toBe('identical');
      expect(comparison.queryChanged).toBe(false);
    } finally {
      await dropThroughControls('postgres', 'orders', index.indexName);
    }
  });

  it('checks that a rewritten query returns the same rows', async () => {
    const settings = { engine: 'postgres' as const, measurement: 'database' as const, warmupRuns: 1, measuredRuns: 5 };
    const original = await run({ ...settings, query: 'SELECT id, total_cents FROM orders WHERE customer_id = 42 ORDER BY id' });
    const same = await run({ ...settings, query: 'SELECT id, total_cents FROM orders WHERE customer_id IN (42) ORDER BY id' });
    const reordered = await run({ ...settings, query: 'SELECT id, total_cents FROM orders WHERE customer_id = 42 ORDER BY id DESC' });
    const other = await run({ ...settings, query: 'SELECT id, total_cents FROM orders WHERE customer_id = 43 ORDER BY id' });

    expect(await benchmarks.compare(original.id, same.id)).toMatchObject({ queryChanged: true, equivalence: { status: 'identical' } });
    expect((await benchmarks.compare(original.id, reordered.id)).equivalence.status).toBe('same-rows-different-order');
    expect((await benchmarks.compare(original.id, other.id)).equivalence.status).toBe('different');
  });

  it('measures application-observed time separately, and refuses to compare it with database time', async () => {
    const database = await run({ engine: 'postgres', query: PG_QUERY, measurement: 'database', warmupRuns: 1, measuredRuns: 5 });
    const application = await run({ engine: 'postgres', query: PG_QUERY, measurement: 'application', warmupRuns: 1, measuredRuns: 5 });
    expect(application.status).toBe('done');
    expect(application.runs.every(({ planningTimeMs }) => planningTimeMs === null)).toBe(true);
    await expect(benchmarks.compare(database.id, application.id)).rejects.toThrow(/measurement differs/);
  });

  it('refuses a result too large to read whole, and the wrong dataset', async () => {
    const large = await run({ engine: 'postgres', query: 'SELECT * FROM order_items', measurement: 'application', warmupRuns: 0, measuredRuns: 5 });
    expect(large.error?.code).toBe('RESULT_TOO_LARGE_TO_BENCHMARK');

    const loaded = await loadedDataset('postgres');
    const wrong = await run({ engine: 'postgres', query: PG_QUERY, measurement: 'database', warmupRuns: 0, measuredRuns: 5, dataset: loaded === 'large' ? 'small' : 'large' });
    expect(wrong.error?.code).toBe('DATASET_MISMATCH');
    expect(activity.running).toBeNull();
  });

  it('runs nothing else, not even an index change, while a benchmark runs', async () => {
    const { id } = benchmarks.start({ engine: 'postgres', query: PG_QUERY, measurement: 'database', warmupRuns: 0, measuredRuns: 30, timeoutMs: 10_000, dataset: await loadedDataset('postgres') });
    try {
      expect(() => benchmarks.start({ engine: 'postgres', query: 'SELECT 1', measurement: 'database', warmupRuns: 0, measuredRuns: 5, timeoutMs: 10_000, dataset: 'small' })).toThrow(/benchmark is running/);
      const prepared = await indexes.prepareCreate({ engine: 'postgres', target: 'orders', columns: [{ name: 'status', order: 'asc' }] });
      await expect(indexes.apply('postgres', prepared.confirmationToken)).rejects.toThrow(/benchmark is running/);
    } finally {
      benchmarks.cancel(id);
      while (benchmarks.get(id).status === 'running') await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(benchmarks.get(id).status).toBe('cancelled');
  });
});

describe('MongoDB: benchmarks on the real database', () => {
  const query = JSON.stringify({ find: 'orders', filter: { customerId: 42 }, sort: { orderedAt: -1 }, limit: 10, projection: { items: 0, payments: 0 } });

  beforeAll(async () => {
    mongoAdmin = new MongoClient(`mongodb://${env.MONGO_HOST}:${env.MONGO_PORT}`, {
      auth: { username: secret('MONGO_ADMIN_USER'), password: secret('MONGO_ADMIN_PASSWORD') },
      authSource: 'admin', directConnection: true, serverSelectionTimeoutMS: env.HEALTH_TIMEOUT_MS,
    });
    await mongoAdmin.connect();
  });

  it('measures fewer documents examined after an index, with 1 ms resolution', async () => {
    const settings = { engine: 'mongodb' as const, query, measurement: 'database' as const, warmupRuns: 2, measuredRuns: 10 };
    const before = await run(settings);
    expect(before.status).toBe('done');
    expect(before.resolutionMs).toBe(1);
    expect(before.runs.every(({ durationMs }) => Number.isInteger(durationMs))).toBe(true);

    const index = await createThroughControls('mongodb', 'orders', [{ name: 'customerId', order: 'asc' }, { name: 'orderedAt', order: 'desc' }]);
    try {
      const after = await run(settings);
      const comparison = await benchmarks.compare(before.id, after.id);
      expect(comparison.work.before?.docsExamined).toBeGreaterThan(1000);
      expect(comparison.work.after?.docsExamined).toBeLessThanOrEqual(10);
      expect(comparison.medianAfterMs).toBeLessThanOrEqual(comparison.medianBeforeMs);
      expect(comparison.plan.removed.some((step) => step.startsWith('COLLSCAN'))).toBe(true);
      expect(comparison.equivalence.status).toBe('identical');
    } finally {
      await dropThroughControls('mongodb', 'orders', index.indexName);
    }
  });

  it('treats documents whose fields differ in order as the same result', async () => {
    const settings = { engine: 'mongodb' as const, measurement: 'application' as const, warmupRuns: 0, measuredRuns: 5 };
    const a = await run({ ...settings, query: JSON.stringify({ find: 'orders', filter: { customerId: 42 }, sort: { _id: 1 }, projection: { status: 1, totalCents: 1 } }) });
    const b = await run({ ...settings, query: JSON.stringify({ find: 'orders', filter: { customerId: { $in: [42] } }, sort: { _id: 1 }, projection: { totalCents: 1, status: 1 } }) });
    expect((await benchmarks.compare(a.id, b.id)).equivalence.status).toBe('identical');
  });
});
