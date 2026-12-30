import { MongoClient } from 'mongodb';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MONGODB_SCENARIOS } from '../../../database/mongodb/scenarios.js';
import { POSTGRES_SCENARIOS } from '../../../database/postgres/scenarios.js';
import { MANAGED_COMMENT } from '../../src/advisor/index-spec.js';
import { MongoDbAdapter } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { loadEnv } from '../../src/config/env.js';
import { MongoMaintenance } from '../../src/maintenance/mongodb-maintenance.js';
import { PostgresMaintenance } from '../../src/maintenance/postgres-maintenance.js';
import { AdvisorService } from '../../src/services/advisor.service.js';
import { IndexManagementService } from '../../src/services/index-management.service.js';
import { QueryService } from '../../src/services/query.service.js';
import { SchemaService } from '../../src/services/schema.service.js';
import type { IndexColumnSpec } from '../../src/types/advisor.js';
import type { DatabaseEngine } from '../../src/types/engine.js';

// Runs in the isolated qlens_integration_test databases that the global setup seeds, with the
// maintenance users from .env. Every index these tests create is dropped again.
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
const advisor = new AdvisorService(queryService, schemaService);
const indexes = new IndexManagementService(maintenance, schemaService);

const pgAdmin = new pg.Client({ host: env.POSTGRES_HOST, port: env.POSTGRES_PORT, database: env.POSTGRES_DB, user: secret('POSTGRES_ADMIN_USER'), password: secret('POSTGRES_ADMIN_PASSWORD') });
const mongoAdmin = new MongoClient(`mongodb://${env.MONGO_HOST}:${env.MONGO_PORT}`, {
  auth: { username: secret('MONGO_ADMIN_USER'), password: secret('MONGO_ADMIN_PASSWORD') },
  authSource: 'admin', directConnection: true, serverSelectionTimeoutMS: env.HEALTH_TIMEOUT_MS,
});

let firstPostgresChange = 0;
beforeAll(async () => {
  await pgAdmin.connect();
  const { rows } = await pgAdmin.query<{ next: string }>('SELECT coalesce(max(id), 0) + 1 AS next FROM qlens_meta.index_changes');
  firstPostgresChange = Number(rows[0]?.next);
});

afterAll(async () => {
  // Leaves the databases as seeding made them, and the change log as it was.
  const { rows } = await pgAdmin.query<{ name: string }>(`SELECT indexrelid::regclass::text AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'shop' AND c.relname LIKE 'qlens\\_%'`);
  for (const { name } of rows) await pgAdmin.query(`DROP INDEX ${name}`);
  await pgAdmin.query('DELETE FROM qlens_meta.index_changes WHERE id >= $1', [firstPostgresChange]);
  await pgAdmin.end();
  await mongoAdmin.close();
  await Promise.all([postgres.close(), mongodb.close(), maintenance.postgres.close(), maintenance.mongodb.close()]);
});

/** The columns of the scenario's own index, from its CREATE INDEX or createIndexes. */
function scenarioColumns(engine: DatabaseEngine, index: string): string[] {
  if (engine === 'postgres') return (/\(([^)]*)\)/.exec(index)?.[1] ?? '').split(',').map((column) => column.trim());
  const command = JSON.parse(index) as { indexes: [{ key: Record<string, number> }] };
  return Object.keys(command.indexes[0].key);
}

// The scenarios where reading everything is right, or most of the data matches.
const NO_INDEX = new Set(['unselective-filter', 'full-aggregate']);

async function createThroughControls(engine: DatabaseEngine, target: string, columns: IndexColumnSpec[]) {
  const prepared = await indexes.prepareCreate({ engine, target, columns });
  const { change } = await indexes.apply(engine, prepared.confirmationToken);
  return { prepared, change };
}

async function dropThroughControls(engine: DatabaseEngine, target: string, name: string) {
  const prepared = await indexes.prepareDrop(engine, target, name);
  return indexes.apply(engine, prepared.confirmationToken);
}

describe('the isolated test databases', () => {
  // Every scenario below assumes the dataset's own indexes only. An index left from a manual
  // experiment once made the MongoDB rare-value scenario get no recommendation.
  it('start with no QLens index in either database', async () => {
    const postgresIndexes = (await indexes.overview('postgres')).indexes.map(({ name }) => name);
    const mongoIndexes = (await indexes.overview('mongodb')).indexes.map(({ name }) => name);
    expect(env.POSTGRES_DB).toBe('qlens_integration_test');
    expect(env.MONGO_DB).toBe('qlens_integration_test');
    expect(postgresIndexes.filter((name) => name.startsWith('qlens_'))).toEqual([]);
    expect(mongoIndexes.filter((name) => name.startsWith('qlens_'))).toEqual([]);
  });
});

describe.each([
  ['postgres', POSTGRES_SCENARIOS],
  ['mongodb', MONGODB_SCENARIOS],
] as const)('%s: advice for every scenario, from real plans', (engine, scenarios) => {
  it.each(scenarios.map((scenario) => [scenario.id, scenario] as const))('%s', async (id, scenario) => {
    const advice = await advisor.advise(engine, scenario.query, 'actual', 20_000);
    if (NO_INDEX.has(id) || !scenario.index) {
      expect(advice.recommendations).toEqual([]);
      expect(advice.notes.length).toBeGreaterThan(0);
      return;
    }
    expect(advice.recommendations).toHaveLength(1);
    const recommended = advice.recommendations[0]?.columns.map(({ name }) => name) ?? [];
    // The covering scenarios add a column so that the index alone can answer. The advisor
    // recommends the keys the filter needs, which are the start of that index.
    expect(recommended.length).toBeGreaterThan(0);
    expect(scenarioColumns(engine, scenario.index).slice(0, recommended.length)).toEqual(recommended);
    if (!id.startsWith('covering')) expect(recommended).toEqual(scenarioColumns(engine, scenario.index));
  });
});

describe('PostgreSQL: creating and dropping through the controls', () => {
  const scenario = POSTGRES_SCENARIOS.find(({ id }) => id === 'compound');

  it('creates the recommended index, which the plan then uses, and drops it again', async () => {
    const [recommendation] = (await advisor.advise('postgres', scenario?.query ?? '', 'actual', 20_000)).recommendations;
    expect(recommendation).toBeDefined();
    const { change } = await createThroughControls('postgres', recommendation?.target ?? '', recommendation?.spec.columns ?? []);
    expect(change).toMatchObject({ action: 'create', succeeded: true, indexName: recommendation?.indexName, command: recommendation?.command });

    const { rows } = await pgAdmin.query<{ comment: string; owner: string }>(
      `SELECT obj_description(c.oid, 'pg_class') AS comment, pg_get_userbyid(c.relowner) AS owner FROM pg_class c WHERE c.relname = $1`,
      [recommendation?.indexName],
    );
    expect(rows[0]).toEqual({ comment: MANAGED_COMMENT, owner: 'qlens_shop_owner' });

    const after = await advisor.advise('postgres', scenario?.query ?? '', 'actual', 20_000);
    expect(after.recommendations).toEqual([]);
    expect(after.plan.nodes.some(({ index }) => index === recommendation?.indexName)).toBe(true);

    const overview = await indexes.overview('postgres');
    expect(overview.indexes.find(({ name }) => name === recommendation?.indexName)).toMatchObject({ createdByQLens: true, protectedReason: null });

    await dropThroughControls('postgres', 'orders', recommendation?.indexName ?? '');
    const gone = await pgAdmin.query('SELECT 1 FROM pg_class WHERE relname = $1', [recommendation?.indexName]);
    expect(gone.rowCount).toBe(0);

    // Only this run's entries: the log keeps earlier ones, possibly for the same index name.
    const changes = (await indexes.overview('postgres')).changes.filter(
      ({ id, indexName }) => Number(id) >= firstPostgresChange && indexName === recommendation?.indexName,
    );
    expect(changes.map(({ action, succeeded }) => `${action} ${succeeded}`)).toEqual(['drop true', 'create true']);
  });

  it('refuses a duplicate of an index that exists', async () => {
    const columns: IndexColumnSpec[] = [{ name: 'status', order: 'asc' }];
    const { prepared } = await createThroughControls('postgres', 'orders', columns);
    await expect(indexes.prepareCreate({ engine: 'postgres', target: 'orders', columns: [{ name: 'status', order: 'desc' }] })).rejects.toThrow(/already/);
    await dropThroughControls('postgres', 'orders', prepared.indexName);
  });

  it.each([
    ['orders', 'orders_pkey', /primary key/],
    ['customers', 'customers_email_key', /unique/],
  ])('never drops %s.%s', async (target, name, reason) => {
    await expect(indexes.prepareDrop('postgres', target, name)).rejects.toThrow(reason);
  });

  it('never drops an index it did not create, even with a QLens name and comment', async () => {
    await pgAdmin.query('CREATE INDEX qlens_orders_lookalike_idx ON shop.orders (shipping_city)');
    await pgAdmin.query(`COMMENT ON INDEX shop.qlens_orders_lookalike_idx IS '${MANAGED_COMMENT}'`);
    await expect(indexes.prepareDrop('postgres', 'orders', 'qlens_orders_lookalike_idx')).rejects.toThrow(/did not create/);
    await pgAdmin.query('DROP INDEX shop.qlens_orders_lookalike_idx');
  });

  it('never drops an index created outside QLens under the name of one it created and lost', async () => {
    const { prepared } = await createThroughControls('postgres', 'orders', [{ name: 'shipping_city', order: 'asc' }]);
    const name = prepared.indexName;
    // Removed another way, as reloading the dataset does, then created again by hand with the
    // same name, keys and comment.
    await pgAdmin.query(`DROP INDEX shop.${name}`);
    expect((await indexes.overview('postgres')).indexes.map((index) => index.name)).not.toContain(name);
    const [removal] = await maintenance.postgres.readChanges(1);
    expect(removal).toMatchObject({ action: 'drop', indexName: name, succeeded: true, command: expect.stringContaining('Not run by QLens') as string });

    await pgAdmin.query(`CREATE INDEX ${name} ON shop.orders (shipping_city)`);
    await pgAdmin.query(`COMMENT ON INDEX shop.${name} IS '${MANAGED_COMMENT}'`);
    try {
      await expect(indexes.prepareDrop('postgres', 'orders', name)).rejects.toThrow(/did not create/);
      expect((await indexes.overview('postgres')).indexes.find((index) => index.name === name)).toMatchObject({ createdByQLens: false });
    } finally {
      await pgAdmin.query(`DROP INDEX shop.${name}`);
    }
  });

  it('never drops an index whose keys were changed outside QLens', async () => {
    const { prepared } = await createThroughControls('postgres', 'orders', [{ name: 'shipping_city', order: 'asc' }]);
    const name = prepared.indexName;
    // Replaced in one transaction, so QLens never sees it missing.
    await pgAdmin.query(`BEGIN; DROP INDEX shop.${name}; CREATE INDEX ${name} ON shop.orders (shipping_city DESC); COMMENT ON INDEX shop.${name} IS '${MANAGED_COMMENT}'; COMMIT`);
    try {
      await expect(indexes.prepareDrop('postgres', 'orders', name)).rejects.toThrow(/replaced outside QLens/);
    } finally {
      await pgAdmin.query(`DROP INDEX shop.${name}`);
    }
  });

  it('records a change that the database refused', async () => {
    // Straight to the maintenance connection, past the validation, with a broken command.
    await expect(
      maintenance.postgres.createIndex({ target: 'orders', name: 'qlens_broken_idx', columns: [], command: 'CREATE INDEX "qlens_broken_idx" ON "shop"."orders" ("no_such_column")' }),
    ).rejects.toThrow();
    const [last] = await maintenance.postgres.readChanges(1);
    expect(last).toMatchObject({ indexName: 'qlens_broken_idx', succeeded: false, errorMessage: expect.stringContaining('no_such_column') as string });
  });
});

describe('PostgreSQL: what each role may do', () => {
  const connect = async (user: string, password: string) => {
    const client = new pg.Client({ host: env.POSTGRES_HOST, port: env.POSTGRES_PORT, database: env.POSTGRES_DB, user, password });
    await client.connect();
    return client;
  };

  it('the query role cannot create an index', async () => {
    const client = await connect(env.POSTGRES_APP_USER, env.POSTGRES_APP_PASSWORD);
    try {
      await expect(client.query('CREATE INDEX x ON shop.orders (status)')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.end();
    }
  });

  it('the maintenance role is not a superuser and cannot reach QLens\u2019s other data', async () => {
    const client = await connect(secret('POSTGRES_MAINT_USER'), secret('POSTGRES_MAINT_PASSWORD'));
    try {
      const { rows } = await client.query<{ rolsuper: boolean }>('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
      expect(rows[0]?.rolsuper).toBe(false);
      await expect(client.query('SELECT * FROM qlens_meta.dataset_loads')).rejects.toMatchObject({ code: '42501' });
      await expect(client.query('DELETE FROM qlens_meta.index_changes')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.end();
    }
  });
});

describe('MongoDB: creating and dropping through the controls', () => {
  it('creates the recommended index, which the plan then uses, and drops it again', async () => {
    const scenario = MONGODB_SCENARIOS.find(({ id }) => id === 'compound');
    const [recommendation] = (await advisor.advise('mongodb', scenario?.query ?? '', 'actual', 20_000)).recommendations;
    expect(recommendation).toBeDefined();
    await createThroughControls('mongodb', 'orders', recommendation?.spec.columns ?? []);
    const after = await advisor.advise('mongodb', scenario?.query ?? '', 'actual', 20_000);
    expect(after.recommendations).toEqual([]);
    expect(after.plan.nodes.some(({ index }) => index === recommendation?.indexName)).toBe(true);
    await dropThroughControls('mongodb', 'orders', recommendation?.indexName ?? '');
    const names = (await mongoAdmin.db(env.MONGO_DB).collection('orders').listIndexes().toArray()).map(({ name }) => String(name));
    expect(names).not.toContain(recommendation?.indexName);
  });

  it.each([
    ['orders', '_id_', /required/],
    ['customers', 'email_1', /unique/],
  ])('never drops %s.%s', async (target, name, reason) => {
    await expect(indexes.prepareDrop('mongodb', target, name)).rejects.toThrow(reason);
  });

  it('never drops an index it did not create', async () => {
    const orders = mongoAdmin.db(env.MONGO_DB).collection('orders');
    await orders.createIndex({ status: 1 }, { name: 'qlens_status_1' });
    try {
      await expect(indexes.prepareDrop('mongodb', 'orders', 'qlens_status_1')).rejects.toThrow(/did not create/);
    } finally {
      await orders.dropIndex('qlens_status_1');
    }
  });

  // What happened during a manual benchmark: QLens created qlens_status_1, the index then
  // disappeared without QLens (a dataset reload, or a shell), and an index of the same name was
  // created outside QLens. The stale "create" in the log must not make it droppable.
  it('never drops an index created outside QLens under the name of one it created and lost', async () => {
    const orders = mongoAdmin.db(env.MONGO_DB).collection('orders');
    await createThroughControls('mongodb', 'orders', [{ name: 'status', order: 'asc' }]);
    await orders.dropIndex('qlens_status_1');
    expect((await indexes.overview('mongodb')).indexes.map(({ name }) => name)).not.toContain('qlens_status_1');
    const [removal] = await maintenance.mongodb.readChanges(1);
    expect(removal).toMatchObject({ action: 'drop', indexName: 'qlens_status_1', succeeded: true, command: expect.stringContaining('Not run by QLens') as string });

    await orders.createIndex({ status: 1 }, { name: 'qlens_status_1' });
    try {
      await expect(indexes.prepareDrop('mongodb', 'orders', 'qlens_status_1')).rejects.toThrow(/did not create/);
    } finally {
      await orders.dropIndex('qlens_status_1');
    }
  });

  it('never drops an index whose keys differ from the one it created', async () => {
    const orders = mongoAdmin.db(env.MONGO_DB).collection('orders');
    await createThroughControls('mongodb', 'orders', [{ name: 'status', order: 'asc' }]);
    // Replaced between two looks: MongoDB has no transactions for indexes, so the stale log
    // entry is still the last one when QLens sees the new index.
    await orders.dropIndex('qlens_status_1');
    await orders.createIndex({ status: -1 }, { name: 'qlens_status_1' });
    try {
      await expect(indexes.prepareDrop('mongodb', 'orders', 'qlens_status_1')).rejects.toThrow(/replaced outside QLens/);
    } finally {
      await orders.dropIndex('qlens_status_1');
    }
  });

  it('the maintenance user cannot read documents', async () => {
    const client = new MongoClient(`mongodb://${env.MONGO_HOST}:${env.MONGO_PORT}`, {
      auth: { username: secret('MONGO_MAINT_USER'), password: secret('MONGO_MAINT_PASSWORD') },
      authSource: 'admin', directConnection: true, serverSelectionTimeoutMS: env.HEALTH_TIMEOUT_MS,
    });
    try {
      await expect(client.db(env.MONGO_DB).collection('orders').findOne({})).rejects.toMatchObject({ code: 13 });
    } finally {
      await client.close();
    }
  });
});
