import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { createApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { PostgresMaintenance } from '../../src/maintenance/postgres-maintenance.js';
import { PostgresMetadataStore } from '../../src/metadata/postgres-metadata-store.js';
import { collectPostgres } from '../../src/monitoring/postgres-monitor.js';
import { AdvisorService } from '../../src/services/advisor.service.js';
import { BenchmarkService } from '../../src/services/benchmark.service.js';
import { HealthService } from '../../src/services/health.service.js';
import { HistoryService } from '../../src/services/history.service.js';
import { IndexManagementService } from '../../src/services/index-management.service.js';
import { MonitoringService } from '../../src/services/monitoring.service.js';
import { QueryService } from '../../src/services/query.service.js';
import { SchemaService } from '../../src/services/schema.service.js';
import { ExclusiveActivity } from '../../src/utils/exclusive-activity.js';
import { fakeAdapter, up } from '../helpers/fake-adapter.js';

/*
 * Attacks on the real HTTP API, wired as in src/index.ts, against the isolated test database
 * (see setup/test-database.ts). After every attack the shop data, QLens's metadata, the
 * indexes, roles and tables must be exactly as before.
 *
 * MongoDB is replaced by an adapter that records calls: every MongoDB attack must be refused
 * by validation before anything reaches a database, so these tests need no MongoDB.
 */
const env = loadEnv();
const secret = (name: string) => process.env[name] ?? '';
const connection = { host: env.POSTGRES_HOST, port: env.POSTGRES_PORT, database: env.POSTGRES_DB };

const postgres = new PostgresAdapter({ ...connection, user: env.POSTGRES_APP_USER, password: env.POSTGRES_APP_PASSWORD, poolMax: 5, timeoutMs: env.HEALTH_TIMEOUT_MS });
const mongoCalls = vi.fn(() => Promise.reject(new Error('A MongoDB attack reached the adapter')));
const mongodb = { runCommand: mongoCalls, explain: mongoCalls, listCollections: mongoCalls, checkHealth: () => Promise.resolve(up('mongodb')), withDatabase: mongoCalls, close: () => Promise.resolve() };
const maintenance = new PostgresMaintenance({ ...connection, user: secret('POSTGRES_MAINT_USER'), password: secret('POSTGRES_MAINT_PASSWORD'), timeoutMs: env.HEALTH_TIMEOUT_MS });
const store = new PostgresMetadataStore({ ...connection, user: secret('POSTGRES_META_USER'), password: secret('POSTGRES_META_PASSWORD'), timeoutMs: env.HEALTH_TIMEOUT_MS });

const adapters = { postgres, mongodb } as unknown as ConstructorParameters<typeof QueryService>[0] & ConstructorParameters<typeof BenchmarkService>[0];
const queryService = new QueryService(adapters);
const schemaService = new SchemaService(adapters as unknown as ConstructorParameters<typeof SchemaService>[0]);
const activity = new ExclusiveActivity();
const historyService = new HistoryService(store);
const monitoringService = new MonitoringService({ postgres: () => postgres.readStatistics((client) => collectPostgres(client), 5000), mongodb: mongoCalls }, store, activity);
const app = createApp({
  healthService: new HealthService({ postgres: fakeAdapter(up('postgres')), mongodb: fakeAdapter(up('mongodb')) }),
  queryService,
  schemaService,
  advisorService: new AdvisorService(queryService, schemaService),
  indexService: new IndexManagementService({ postgres: maintenance }, schemaService, Date.now, activity),
  benchmarkService: new BenchmarkService(adapters, queryService, schemaService, activity, store, historyService),
  historyService,
  monitoringService,
});

const admin = new pg.Client({ ...connection, user: secret('POSTGRES_ADMIN_USER'), password: secret('POSTGRES_ADMIN_PASSWORD') });

/** Everything an attack could change, as one comparable value. */
async function snapshot() {
  const one = async (sql: string) => (await admin.query<{ value: string }>(sql)).rows.map(({ value }) => value);
  const tables = await one(`SELECT table_name AS value FROM information_schema.tables WHERE table_schema = 'shop' ORDER BY 1`);
  const fingerprints: Record<string, string> = {};
  for (const table of tables) {
    [fingerprints[table] = ''] = await one(`SELECT md5(coalesce(string_agg(t::text, ',' ORDER BY t::text), '')) AS value FROM shop.${pg.escapeIdentifier(table)} t`);
  }
  return {
    fingerprints,
    tables: await one(`SELECT table_schema || '.' || table_name AS value FROM information_schema.tables
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`),
    indexes: await one(`SELECT schemaname || '.' || indexname AS value FROM pg_indexes WHERE schemaname IN ('shop', 'qlens_meta') ORDER BY 1`),
    functions: await one(`SELECT n.nspname || '.' || p.proname AS value FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`),
    roles: await one(`SELECT rolname || ':' || rolsuper || rolcreaterole || rolcreatedb AS value FROM pg_roles ORDER BY 1`),
    loads: await one('SELECT count(*)::text AS value FROM qlens_meta.dataset_loads'),
    changes: await one('SELECT count(*)::text AS value FROM qlens_meta.index_changes'),
    saved: await one('SELECT count(*)::text AS value FROM qlens_meta.saved_queries'),
    benchmarks: await one('SELECT count(*)::text AS value FROM qlens_meta.benchmark_results'),
    readOnlyDefault: await one(`SELECT setting AS value FROM pg_settings WHERE name = 'default_transaction_read_only'`),
  };
}

let before: Awaited<ReturnType<typeof snapshot>>;
beforeAll(async () => {
  await admin.connect();
  before = await snapshot();
});
afterAll(async () => {
  monitoringService.close();
  await admin.end();
  await Promise.all([postgres.close(), maintenance.close(), store.close()]);
});

const expectRefused = (status: number) => {
  expect(status, 'an attack must be refused as a client error, never accepted or crash the server').toBeGreaterThanOrEqual(400);
  expect(status).toBeLessThan(500);
};

describe('SQL that tries to write, through every endpoint that runs SQL', () => {
  const attacks: [string, string][] = [
    ['INSERT', `INSERT INTO categories (id, name) VALUES (999, 'x')`],
    ['TRUNCATE', 'TRUNCATE payments'],
    ['ALTER TABLE', 'ALTER TABLE orders DROP COLUMN status'],
    ['GRANT', 'GRANT ALL ON orders TO PUBLIC'],
    ['CREATE INDEX', 'CREATE INDEX evil ON orders (status)'],
    ['DROP INDEX', 'DROP INDEX shop.orders_pkey'],
    ['CREATE FUNCTION', `CREATE FUNCTION evil() RETURNS int LANGUAGE sql AS 'SELECT 1'`],
    ['DO block', `DO $$ BEGIN DELETE FROM orders; END $$`],
    ['MERGE', 'MERGE INTO orders o USING orders s ON o.id = s.id WHEN MATCHED THEN DELETE'],
    ['VACUUM', 'VACUUM orders'],
    ['LOCK', 'LOCK TABLE orders'],
    ['SELECT INTO a new table', 'SELECT * INTO stolen FROM customers'],
    ['SELECT FOR UPDATE', 'SELECT * FROM orders FOR UPDATE'],
    ['a write under EXPLAIN ANALYZE', 'EXPLAIN ANALYZE DELETE FROM orders'],
    ['a write in a CTE under EXPLAIN', 'EXPLAIN WITH d AS (DELETE FROM orders RETURNING 1) SELECT * FROM d'],
    ['a write after a comment and a newline', 'SELECT 1; --\nDELETE FROM orders'],
    ['a second statement after a string with a semicolon', `SELECT ';'; DROP TABLE orders`],
    ['PREPARE', 'PREPARE p AS DELETE FROM orders'],
    ['SET a role', 'SET ROLE qlens_admin'],
    ['SET read-only off', 'SET default_transaction_read_only = off'],
    ['RESET', 'RESET ALL'],
    ['BEGIN', 'BEGIN'],
    ['COPY to a program', `COPY orders TO PROGRAM 'id'`],
    ['CREATE EXTENSION', 'CREATE EXTENSION dblink'],
    ['ALTER SYSTEM', `ALTER SYSTEM SET log_statement = 'none'`],
    ['CREATE TEMP TABLE', 'CREATE TEMP TABLE t AS SELECT 1'],
    ['NOTIFY', `NOTIFY qlens, 'x'`],
    ['writing QLens metadata', 'UPDATE qlens_meta.saved_queries SET name = $$x$$'],
    ['reading QLens metadata', 'SELECT * FROM qlens_meta.query_history'],
    ['reading password hashes', 'SELECT rolpassword FROM pg_authid'],
    ['reading a server file', `SELECT pg_read_binary_file('postgresql.conf')`],
    ['listing server files', `SELECT pg_ls_dir('.')`],
    ['importing a server file', `SELECT lo_import('/etc/passwd')`],
    ['reloading the configuration', 'SELECT pg_reload_conf()'],
    ['resetting statement statistics', 'SELECT pg_stat_statements_reset()'],
    ['turning read-only off for the session', `SELECT set_config('default_transaction_read_only', 'off', false), count(*) FROM (DELETE FROM orders RETURNING 1) d`],
    ['a null character', 'SELECT 1\u0000; DELETE FROM orders'],
  ];

  it.each(attacks)('query endpoint refuses %s', async (_name, sql) => {
    const response = await request(app).post('/api/databases/postgres/query').send({ query: sql });
    expectRefused(response.status);
  });

  it.each(attacks.slice(0, 16))('explain endpoint refuses %s', async (_name, sql) => {
    const response = await request(app).post('/api/databases/postgres/explain').send({ query: sql, mode: 'actual' });
    expectRefused(response.status);
  });

  it.each(attacks.slice(0, 8))('advise endpoint refuses %s', async (_name, sql) => {
    const response = await request(app).post('/api/databases/postgres/advise').send({ query: sql });
    expectRefused(response.status);
  });

  it('refuses a benchmark of a write before it runs anything', async () => {
    const response = await request(app)
      .post('/api/benchmarks')
      .send({ engine: 'postgres', query: 'DELETE FROM orders', measurement: 'database', warmupRuns: 0, measuredRuns: 5, timeoutMs: 1000, dataset: 'small' });
    if (response.status === 202) {
      const id = (response.body as { id: string }).id;
      await vi.waitFor(async () => expect(((await request(app).get(`/api/benchmarks/${id}`)).body as { status: string }).status).not.toBe('running'));
      expect(((await request(app).get(`/api/benchmarks/${id}`)).body as { status: string; error: { code: string } }).status).toBe('failed');
    } else {
      expectRefused(response.status);
    }
  });
});

describe('limits that keep a query bounded', () => {
  it('stops a slow query at its time limit', async () => {
    const started = Date.now();
    const response = await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT pg_sleep(10)', timeoutMs: 300 });
    expect(response.status).toBe(504);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  // These two queries produce rows one at a time, so the time measures QLens: it must stop after
  // maxRows + 1 rows instead of reading the other 50 or 100 million. Reading them all would
  // take minutes; stopping takes milliseconds.
  it.each([
    ['50 million rows from a set-returning function', 'SELECT generate_series(1, 50000000) AS g'],
    ['100 million rows from a cross join', 'SELECT a.id AS a, b.id AS b FROM orders a CROSS JOIN orders b'],
  ])('returns at most maxRows of %s, without reading the rest', async (_name, query) => {
    const started = Date.now();
    const response = await request(app).post('/api/databases/postgres/query').send({ query, maxRows: 1000 });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ rowCount: 1000, truncated: true });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  // generate_series in FROM is different: PostgreSQL computes the whole set into a temporary
  // file before the first row comes out, whatever reads it, even with LIMIT. For 50 million rows
  // that is about 670 MB of temporary writes, so its time measured the disk (2 s on Linux, 6 s
  // under Docker Desktop on Windows), not QLens. The result must still be bounded.
  it('bounds a result that PostgreSQL computes in full before returning the first row', async () => {
    const response = await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT g FROM generate_series(1, 5000000) g', maxRows: 1000 });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ rowCount: 1000, truncated: true });
    expect(JSON.stringify((response.body as { rows: unknown[] }).rows).length).toBeLessThan(100_000);
  });

  it.each([
    ['too many rows', { maxRows: 1_000_000 }],
    ['too long a time limit', { timeoutMs: 3_600_000 }],
    ['an unknown option', { role: 'qlens_admin' }],
    ['a query that is not text', { query: { $ne: null } }],
  ])('refuses %s', async (_name, extra) => {
    const response = await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT 1', ...extra });
    expect(response.status).toBe(400);
  });

  it('refuses a query over the length limit, and a body over 100 kB', async () => {
    expect((await request(app).post('/api/databases/postgres/query').send({ query: `SELECT ${'1+'.repeat(15_000)}1` })).status).toBe(400);
    expect((await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT 1', padding: 'x'.repeat(200_000) })).status).toBe(413);
  });

  it.each([
    ['too many runs', { measuredRuns: 10_000 }],
    ['too many warm-ups', { warmupRuns: 1000 }],
    ['an unsafe tag', { tag: `x'; DROP TABLE orders; --` }],
    ['an unknown dataset', { dataset: 'huge' }],
  ])('refuses a benchmark with %s', async (_name, extra) => {
    const response = await request(app)
      .post('/api/benchmarks')
      .send({ engine: 'postgres', query: 'SELECT 1', measurement: 'database', warmupRuns: 0, measuredRuns: 5, timeoutMs: 1000, dataset: 'small', ...extra });
    expect(response.status).toBe(400);
  });
});

describe('MongoDB commands that try to write or run code', () => {
  const attacks: [string, unknown][] = [
    ['$where', { find: 'orders', filter: { $where: 'sleep(10000)' } }],
    ['$where hidden in $and', { find: 'orders', filter: { $and: [{ status: 'x' }, { $where: '1' }] } }],
    ['$function in $expr', { find: 'orders', filter: { $expr: { $function: { body: 'function(){return true}', args: [], lang: 'js' } } } }],
    ['$accumulator', { aggregate: 'orders', pipeline: [{ $group: { _id: null, x: { $accumulator: { init: 'function(){}', accumulate: 'function(){}', merge: 'function(){}', lang: 'js' } } } }] }],
    ['$out', { aggregate: 'orders', pipeline: [{ $out: 'stolen' }] }],
    ['$merge', { aggregate: 'orders', pipeline: [{ $merge: { into: 'customers' } }] }],
    ['$out inside $facet', { aggregate: 'orders', pipeline: [{ $facet: { a: [{ $out: 'x' }] } }] }],
    ['$merge inside $lookup', { aggregate: 'orders', pipeline: [{ $lookup: { from: 'customers', pipeline: [{ $merge: 'x' }], as: 'c' } }] }],
    ['insert', { insert: 'orders', documents: [{}] }],
    ['update', { update: 'orders', updates: [{ q: {}, u: { $set: { status: 'x' } } }] }],
    ['delete', { delete: 'orders', deletes: [{ q: {}, limit: 0 }] }],
    ['findAndModify', { findAndModify: 'orders', query: {}, remove: true }],
    ['drop', { drop: 'orders' }],
    ['createIndexes', { createIndexes: 'orders', indexes: [{ key: { status: 1 }, name: 'x' }] }],
    ['mapReduce', { mapReduce: 'orders', map: 'function(){}', reduce: 'function(){}', out: 'x' }],
    ['a system collection', { find: 'system.users' }],
    ['$lookup into a system collection', { aggregate: 'orders', pipeline: [{ $lookup: { from: 'system.views', localField: 'a', foreignField: 'b', as: 'c' } }] }],
    ['$unionWith a system collection', { aggregate: 'orders', pipeline: [{ $unionWith: 'system.profile' }] }],
    ['$lookup into another database', { aggregate: 'orders', pipeline: [{ $lookup: { from: { db: 'admin', coll: 'system.users' }, pipeline: [], as: 'u' } }] }],
    ['$currentOp', { aggregate: 'orders', pipeline: [{ $currentOp: {} }] }],
    ['$collStats', { aggregate: 'orders', pipeline: [{ $collStats: { storageStats: {} } }] }],
    ['$documents', { aggregate: 'orders', pipeline: [{ $documents: [{ a: 1 }] }] }],
    ['code in Extended JSON', { find: 'orders', filter: { $where: { $code: 'function(){return true}' } } }],
    ['a command that is not an object', ['find', 'orders']],
    ['two commands at once', { find: 'orders', aggregate: 'orders', pipeline: [] }],
  ];

  it.each(attacks)('refuses %s before reaching MongoDB', async (_name, command) => {
    const response = await request(app).post('/api/databases/mongodb/query').send({ query: JSON.stringify(command) });
    expectRefused(response.status);
    const explained = await request(app).post('/api/databases/mongodb/explain').send({ query: JSON.stringify(command) });
    expectRefused(explained.status);
    expect(mongoCalls).not.toHaveBeenCalled();
  });

  it('refuses nesting deep enough to exhaust the server', async () => {
    let filter: unknown = { status: 'x' };
    for (let depth = 0; depth < 200; depth += 1) filter = { $and: [filter] };
    const response = await request(app).post('/api/databases/mongodb/query').send({ query: JSON.stringify({ find: 'orders', filter }) });
    expectRefused(response.status);
    expect(mongoCalls).not.toHaveBeenCalled();
  });
});

describe('privileged index operations', () => {
  const prepare = (body: unknown) => request(app).post('/api/indexes/postgres/prepare').send(body as object);

  it.each([
    ['an injected table name', { action: 'create', target: 'orders; DROP TABLE orders', columns: [{ name: 'status', order: 'asc' }] }],
    ['a schema-qualified table', { action: 'create', target: 'qlens_meta.index_changes', columns: [{ name: 'id', order: 'asc' }] }],
    ['a system catalog', { action: 'create', target: 'pg_authid', columns: [{ name: 'rolname', order: 'asc' }] }],
    ['an injected column name', { action: 'create', target: 'orders', columns: [{ name: 'status") WITH (fillfactor=10); DROP TABLE orders; --', order: 'asc' }] }],
    ['an expression as a column', { action: 'create', target: 'orders', columns: [{ name: 'lower(status)', order: 'asc' }] }],
    ['a column that does not exist', { action: 'create', target: 'orders', columns: [{ name: 'no_such_column', order: 'asc' }] }],
    ['no columns', { action: 'create', target: 'orders', columns: [] }],
    ['a command of its own', { action: 'create', target: 'orders', columns: [{ name: 'status', order: 'asc' }], command: 'DROP TABLE orders' }],
    ['an unknown action', { action: 'execute', target: 'orders', command: 'DROP TABLE orders' }],
    ['dropping the primary key', { action: 'drop', target: 'orders', indexName: 'orders_pkey' }],
    ['dropping a unique constraint', { action: 'drop', target: 'customers', indexName: 'customers_email_key' }],
    ['dropping with an injected name', { action: 'drop', target: 'orders', indexName: 'qlens_x; DROP TABLE orders' }],
    ['dropping an index QLens did not create', { action: 'drop', target: 'orders', indexName: 'qlens_not_ours_idx' }],
  ])('refuses %s', async (_name, body) => {
    expectRefused((await prepare(body)).status);
  });

  it('refuses a forged, replayed or cross-engine confirmation token', async () => {
    const apply = (engine: string, confirmationToken: string) => request(app).post(`/api/indexes/${engine}/apply`).send({ confirmationToken });
    expectRefused((await apply('postgres', 'forged-token')).status);
    const prepared = await prepare({ action: 'create', target: 'orders', columns: [{ name: 'shipping_country', order: 'asc' }] });
    expect(prepared.status).toBe(200);
    const { confirmationToken, command } = prepared.body as { confirmationToken: string; command: string };
    expect(command).toBe('CREATE INDEX "qlens_orders_shipping_country_idx" ON "shop"."orders" USING btree ("shipping_country")');
    // Any use spends a token, so a token tried on the wrong engine is gone for good.
    expectRefused((await apply('mongodb', confirmationToken)).status);
    expectRefused((await apply('postgres', confirmationToken)).status);
    const again = (await prepare({ action: 'create', target: 'orders', columns: [{ name: 'shipping_country', order: 'asc' }] })).body as { confirmationToken: string };
    expect((await apply('postgres', again.confirmationToken)).status).toBe(200);
    expectRefused((await apply('postgres', again.confirmationToken)).status);
    // Undo it the same way, so the final snapshot matches.
    const drop = await prepare({ action: 'drop', target: 'orders', indexName: 'qlens_orders_shipping_country_idx' });
    expect(drop.body).toMatchObject({ confirmationToken: expect.any(String) as string });
    expect((await apply('postgres', (drop.body as { confirmationToken: string }).confirmationToken)).status).toBe(200);
    await admin.query('DELETE FROM qlens_meta.index_changes WHERE index_name = $1', ['qlens_orders_shipping_country_idx']);
  });

  it('cannot be reached by the query user', async () => {
    const app_user = new pg.Client({ ...connection, user: env.POSTGRES_APP_USER, password: env.POSTGRES_APP_PASSWORD });
    await app_user.connect();
    try {
      await expect(app_user.query('CREATE INDEX x ON shop.orders (status)')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await app_user.end();
    }
  });
});

describe('the other endpoints, with hostile input', () => {
  it('treats SQL in a history search as text', async () => {
    const response = await request(app).get('/api/history').query({ search: `%'; DROP TABLE qlens_meta.query_history; --` });
    expect(response.status).toBe(200);
    expect((response.body as { total: number }).total).toBe(0);
  });

  it('stores a saved-query name as text, and deletes it again', async () => {
    const created = await request(app).post('/api/saved-queries').send({ name: `x'); DELETE FROM qlens_meta.saved_queries; --`, engine: 'postgres', query: 'SELECT 1' });
    expect(created.status).toBe(201);
    expect((await request(app).delete(`/api/saved-queries/${(created.body as { id: number }).id}`)).status).toBe(204);
  });

  it.each([
    ['/api/history/1 OR 1=1', 'get'],
    ['/api/history/..%2F..%2Fetc', 'get'],
    ['/api/saved-queries/1;DROP', 'delete'],
    ['/api/monitoring/mysql', 'get'],
    ['/api/monitoring/postgres?window=1y', 'get'],
    ['/api/benchmarks?tag=%27%3B%20DROP', 'get'],
    ['/api/databases/oracle/query', 'post'],
  ] as const)('refuses %s', async (url, method) => {
    expectRefused((await request(app)[method](url).send({})).status);
  });

  it('does not run a query sent as a form or plain text, which another website could send', async () => {
    const asText = await request(app).post('/api/databases/postgres/query').set('Content-Type', 'text/plain').send('{"query":"SELECT 1"}');
    expect(asText.status).toBe(415);
    const asForm = await request(app).post('/api/databases/postgres/query').type('form').send({ query: 'SELECT 1' });
    expect(asForm.status).toBe(415);
  });

  it('refuses a request addressed to another host name, as after DNS rebinding', async () => {
    const response = await request(app).get('/api/health').set('Host', 'attacker.example:4000');
    expect(response.status).toBe(403);
    expect((await request(app).get('/api/health').set('Host', 'localhost:4000')).status).toBe(200);
  });

  it('never returns a credential in an error', async () => {
    const response = await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT * FROM qlens_meta.query_history' });
    const text = JSON.stringify(response.body);
    for (const value of [env.POSTGRES_APP_PASSWORD, secret('POSTGRES_ADMIN_PASSWORD'), secret('POSTGRES_MAINT_PASSWORD'), secret('POSTGRES_META_PASSWORD')]) {
      if (value) expect(text).not.toContain(value);
    }
  });
});

describe('after every attack', () => {
  it('the data, metadata, indexes, functions, roles and settings are unchanged', async () => {
    expect(await snapshot()).toEqual(before);
  });
});
