import { MongoClient, type Document } from 'mongodb';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MONGODB_SCENARIOS } from '../../../database/mongodb/scenarios.js';
import { POSTGRES_SCENARIOS } from '../../../database/postgres/scenarios.js';
import { toExplainable } from '../../src/adapters/mongodb/explain-runner.js';
import { MongoDbAdapter } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { loadEnv } from '../../src/config/env.js';
import { parseMongoPlan } from '../../src/plans/mongodb-plan-parser.js';
import { parsePostgresPlan } from '../../src/plans/postgres-plan-parser.js';
import { QueryService } from '../../src/services/query.service.js';
import type { ExecutionPlan } from '../../src/types/plan.js';
import { parseMongoCommand } from '../../src/validators/mongo-command.validator.js';
import { createTestApp } from '../helpers/create-test-app.js';

// Real explain output from both databases, read by the parsers. The plans before an index
// go through the whole application. Those after an index need the administrator, who adds
// the index, explains, and removes it again.
const env = loadEnv();
const secret = (name: string) => process.env[name] ?? '';
const shared = { poolMax: 5, timeoutMs: env.HEALTH_TIMEOUT_MS };

const postgres = new PostgresAdapter({
  host: env.POSTGRES_HOST, port: env.POSTGRES_PORT, database: env.POSTGRES_DB,
  user: env.POSTGRES_APP_USER, password: env.POSTGRES_APP_PASSWORD, ...shared,
});
const mongodb = new MongoDbAdapter({
  host: env.MONGO_HOST, port: env.MONGO_PORT, database: env.MONGO_DB,
  user: env.MONGO_APP_USER, password: env.MONGO_APP_PASSWORD, ...shared,
});
const queryService = new QueryService({ postgres, mongodb });
const app = createTestApp({ queryService });

const pgAdmin = new pg.Client({
  host: env.POSTGRES_HOST, port: env.POSTGRES_PORT, database: env.POSTGRES_DB,
  user: secret('POSTGRES_ADMIN_USER'), password: secret('POSTGRES_ADMIN_PASSWORD'),
  options: '-c search_path=shop,public',
});
const mongoAdmin = new MongoClient(`mongodb://${env.MONGO_HOST}:${env.MONGO_PORT}`, {
  auth: { username: secret('MONGO_ADMIN_USER'), password: secret('MONGO_ADMIN_PASSWORD') },
  authSource: 'admin', directConnection: true, serverSelectionTimeoutMS: env.HEALTH_TIMEOUT_MS,
});

beforeAll(() => pgAdmin.connect());
afterAll(() => Promise.all([postgres.close(), mongodb.close(), pgAdmin.end(), mongoAdmin.close()]));

/** One line per node, as PostgreSQL's text format and the scenario files write them. */
function describePlan(plan: ExecutionPlan): string {
  return plan.nodes
    .map((node) => [node.operation, node.index && `using ${node.index}`, node.relation && `on ${node.relation}`].filter(Boolean).join(' '))
    .join('\n');
}

function expectSound(plan: ExecutionPlan) {
  expect(plan.diagnostics.some(({ code }) => code === 'PLAN_UNREADABLE')).toBe(false);
  for (const node of plan.nodes) {
    if (node.engine === 'postgres' && node.actual) expect(node.actual.selfTimeMs).toBeGreaterThanOrEqual(0);
  }
}

describe.each(POSTGRES_SCENARIOS.map((scenario) => [scenario.id, scenario] as const))('PostgreSQL plan of %s', (_id, scenario) => {
  it.each(['estimated', 'actual'] as const)('%s, through the whole application', async (mode) => {
    const result = await queryService.explain('postgres', scenario.query, mode, 20_000);
    expectSound(result.plan);
    for (const text of scenario.before) expect(describePlan(result.plan)).toContain(text);

    if (mode === 'actual' && result.plan.engine === 'postgres') {
      // The plan's row count matches what the query really returns.
      const sql = scenario.query.replace(/;\s*$/, '');
      const counted = await postgres.runQuery(`SELECT count(*) FROM (${sql}) q`, { maxRows: 1, timeoutMs: 20_000 });
      expect(result.plan.summary.actualRows).toBe(Number(counted.rows[0]?.[0]));
      expect(result.databaseDurationMs).toBe(result.plan.summary.executionTimeMs);
    }
  });

  it.runIf(scenario.index)('actual, after adding its index', async () => {
    await pgAdmin.query('BEGIN');
    try {
      await pgAdmin.query(scenario.index ?? '');
      const { rows } = await pgAdmin.query<[unknown]>({
        text: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${scenario.query}`,
        rowMode: 'array',
      });
      const plan = parsePostgresPlan(rows[0]?.[0], 'actual');
      expectSound(plan);
      for (const text of scenario.after ?? []) expect(describePlan(plan)).toContain(text);
      for (const text of scenario.gone ?? []) expect(describePlan(plan)).not.toContain(text);
    } finally {
      await pgAdmin.query('ROLLBACK');
    }
  });
});

describe('PostgreSQL diagnostics on real plans', () => {
  it('flag the selective scan, and not the same query once indexed', async () => {
    const scenario = POSTGRES_SCENARIOS.find(({ id }) => id === 'selective-filter');
    const before = await queryService.explain('postgres', scenario?.query ?? '', 'actual', 20_000);
    expect(before.plan.diagnostics.map(({ code }) => code)).toContain('PG_SELECTIVE_SEQ_SCAN');

    await pgAdmin.query('BEGIN');
    try {
      await pgAdmin.query(scenario?.index ?? '');
      const { rows } = await pgAdmin.query<[unknown]>({ text: `EXPLAIN (ANALYZE, FORMAT JSON) ${scenario?.query}`, rowMode: 'array' });
      expect(parsePostgresPlan(rows[0]?.[0], 'actual').diagnostics.map(({ code }) => code)).not.toContain('PG_SELECTIVE_SEQ_SCAN');
    } finally {
      await pgAdmin.query('ROLLBACK');
    }
  });
});

describe.each(MONGODB_SCENARIOS.map((scenario) => [scenario.id, scenario] as const))('MongoDB plan of %s', (_id, scenario) => {
  // The scenario files quote "SORT" so that it does not match SORT_KEY_GENERATOR in JSON.
  const stage = (text: string) => text.replaceAll('"', '');

  it.each(['estimated', 'actual'] as const)('%s, through the whole application', async (mode) => {
    const result = await queryService.explain('mongodb', scenario.query, mode, 20_000);
    expectSound(result.plan);
    const operations = result.plan.nodes.map(({ operation }) => operation);
    for (const text of scenario.before) expect(operations).toContain(stage(text));
    if (mode === 'actual') expect(result.plan.summary).toMatchObject({ executionTimeMs: expect.any(Number) as number });
  });

  it.runIf(scenario.index)('actual, after adding its index', async () => {
    const db = mongoAdmin.db(env.MONGO_DB);
    const command = JSON.parse(scenario.index ?? '{}') as { createIndexes: string; indexes: [{ name: string }] };
    await db.command(command);
    try {
      const explained = toExplainable(parseMongoCommand(scenario.query), 20_000);
      const raw = await db.command({ explain: explained, verbosity: 'executionStats' });
      const plan = parseMongoPlan(JSON.parse(JSON.stringify(raw)) as Document, 'actual');
      expectSound(plan);
      const text = [...plan.nodes.map(({ operation }) => operation), ...plan.nodes.map(({ index }) => index ?? '')];
      for (const item of scenario.after ?? []) expect(text).toContain(stage(item));
      for (const item of scenario.gone ?? []) expect(text).not.toContain(stage(item));
    } finally {
      await db.collection(command.createIndexes).dropIndex(command.indexes[0].name);
    }
  });
});

describe('the explain endpoint against real databases', () => {
  const post = (engine: string, body: object) => request(app).post(`/api/databases/${engine}/explain`).send(body);

  it('places an error where it is in the query, not in the EXPLAIN that QLens added', async () => {
    const response = await post('postgres', { query: 'SELECT nope FROM orders', mode: 'actual' }).expect(422);
    expect(response.body).toMatchObject({ error: { database: { code: '42703', position: 8 } } });
  });

  it('does not run the query for an estimated plan', async () => {
    const startedAt = Date.now();
    await post('postgres', { query: 'SELECT pg_sleep(5)', mode: 'estimated' }).expect(200);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it.each([
    ['postgres', 'SELECT pg_sleep(10)'],
    ['mongodb', JSON.stringify({ aggregate: 'orders', pipeline: [{ $match: { $expr: { $lt: [{ $size: { $range: [0, { $add: ['$_id', 100_000] }] } }, 0] } } }] })],
  ])('stops a slow %s query that is being profiled', async (engine, query) => {
    const response = await post(engine, { query, mode: 'actual', timeoutMs: 300 }).expect(504);
    expect(response.body).toMatchObject({ error: { code: 'QUERY_TIMEOUT' } });
  });

  it('refuses a write in a MongoDB command before explaining it', async () => {
    await post('mongodb', { query: '{"aggregate":"orders","pipeline":[{"$out":"x"}]}', mode: 'actual' }).expect(422);
  });
});
