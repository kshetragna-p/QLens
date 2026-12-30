import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { MongoDbAdapter } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { loadEnv } from '../../src/config/env.js';
import { QueryService } from '../../src/services/query.service.js';
import { createTestApp } from '../helpers/create-test-app.js';

// The complete path: HTTP request, validation, service, adapter, real database, response.
const env = loadEnv();
const shared = { poolMax: 5, timeoutMs: env.HEALTH_TIMEOUT_MS };
const postgres = new PostgresAdapter({
  host: env.POSTGRES_HOST,
  port: env.POSTGRES_PORT,
  database: env.POSTGRES_DB,
  user: env.POSTGRES_APP_USER,
  password: env.POSTGRES_APP_PASSWORD,
  ...shared,
});
const mongodb = new MongoDbAdapter({
  host: env.MONGO_HOST,
  port: env.MONGO_PORT,
  database: env.MONGO_DB,
  user: env.MONGO_APP_USER,
  password: env.MONGO_APP_PASSWORD,
  ...shared,
});
const app = createTestApp({ queryService: new QueryService({ postgres, mongodb }) });
afterAll(() => Promise.all([postgres.close(), mongodb.close()]));

const post = (engine: string, query: string, options = {}) =>
  request(app).post(`/api/databases/${engine}/query`).send({ query, ...options });

describe.each([
  ['postgres', 'SELECT id FROM orders ORDER BY id', 'SELECT id FROM orders WHERE id = -1', 'DELETE FROM orders'],
  [
    'mongodb',
    '{"find":"orders","projection":{"_id":1},"sort":{"_id":1}}',
    '{"find":"orders","filter":{"_id":-1}}',
    '{"aggregate":"orders","pipeline":[{"$out":"x"}]}',
  ],
])('the %s query endpoint', (engine, valid, empty, unauthorised) => {
  it('returns rows with everything needed to identify the execution', async () => {
    const response = await post(engine, valid, { maxRows: 3 }).expect(200);
    expect(response.body).toMatchObject({
      engine,
      queryId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      rowCount: 3,
      truncated: true,
      truncationReason: 'row_limit',
      databaseDurationMs: null,
    });
    const { executedAt, applicationDurationMs } = response.body as { executedAt: string; applicationDurationMs: number };
    expect(Math.abs(Date.now() - Date.parse(executedAt))).toBeLessThan(10_000);
    expect(applicationDurationMs).toBeGreaterThan(0);
  });

  it('gives every execution its own ID', async () => {
    const ids = await Promise.all([1, 2, 3].map(async () => ((await post(engine, valid)).body as { queryId: string }).queryId));
    expect(new Set(ids).size).toBe(3);
  });

  it('returns an empty result with HTTP 200', async () => {
    const response = await post(engine, empty).expect(200);
    expect(response.body).toMatchObject({ rowCount: 0, truncated: false, truncationReason: null });
  });

  it('refuses a write with HTTP 422', async () => {
    const response = await post(engine, unauthorised).expect(422);
    expect(response.body).toMatchObject({ error: { code: 'UNSUPPORTED_OPERATION', execution: { engine } } });
  });
});

describe('SQL syntax errors', () => {
  it('are placed exactly where PostgreSQL itself places them', async () => {
    // QLens parses first and reports the error itself. This compares it with the database.
    for (const sql of ['SELECT * FORM orders', `\n\n-- é 🙂\nSELECT '🙂' FORM x y`, 'SELECT (((', 'SELECT id, FROM orders']) {
      const response = await post('postgres', sql).expect(422);
      const reported = (response.body as { error: { message: string; database: object } }).error;
      const fromDatabase = await postgres.runQuery(sql, { maxRows: 1, timeoutMs: 1_000 }).catch((error: unknown) => error);
      expect(fromDatabase).toMatchObject({ message: reported.message, database: reported.database });
    }
  });

  it('leave errors about names and types to the database, which knows the tables', async () => {
    const column = await post('postgres', 'SELECT nope FROM orders').expect(422);
    expect(column.body).toMatchObject({ error: { database: { code: '42703', position: 8 } } });
    const table = await post('postgres', 'SELECT * FROM ordrs').expect(422);
    expect(table.body).toMatchObject({ error: { database: { code: '42P01' } } });
  });
});

it('stops a slow query with HTTP 504', async () => {
  const response = await post('postgres', 'SELECT pg_sleep(10)', { timeoutMs: 200 }).expect(504);
  expect(response.body).toMatchObject({ error: { code: 'QUERY_TIMEOUT', execution: { engine: 'postgres' } } });
});
