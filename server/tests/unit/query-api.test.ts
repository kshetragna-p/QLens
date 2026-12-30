import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { QueryService } from '../../src/services/query.service.js';
import type { AdapterResult, MongoDocuments, PostgresRows } from '../../src/types/query.js';
import { DatabaseUnavailableError, QueryRejectedError, QueryTimeoutError } from '../../src/utils/app-error.js';
import { createTestApp } from '../helpers/create-test-app.js';

const pgResult: AdapterResult<PostgresRows> = {
  engine: 'postgres',
  durationMs: 1.23456,
  truncated: false,
  truncationReason: null,
  columns: [{ name: 'n', type: 'int4' }],
  rows: [['1']],
};
const mongoResult: AdapterResult<MongoDocuments> = {
  engine: 'mongodb',
  durationMs: 1,
  truncated: false,
  truncationReason: null,
  documents: [],
};

function setup() {
  const runQuery = vi.fn(() => Promise.resolve(pgResult));
  const runCommand = vi.fn(() => Promise.resolve(mongoResult));
  const queryService = new QueryService({ postgres: { runQuery }, mongodb: { runCommand } });
  return { app: createTestApp({ queryService }), runQuery, runCommand };
}

describe('POST /api/databases/:engine/query', () => {
  it('passes the SQL and default limits to PostgreSQL', async () => {
    const { app, runQuery } = setup();
    const response = await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT 1' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      queryId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      engine: 'postgres',
      executedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) as string,
      applicationDurationMs: 1.235,
      databaseDurationMs: null,
      rowCount: 1,
      truncated: false,
      truncationReason: null,
      columns: pgResult.columns,
      rows: pgResult.rows,
    });
    expect(runQuery).toHaveBeenCalledWith('SELECT 1', { maxRows: 100, timeoutMs: 10_000 });
  });

  it('passes a parsed command to MongoDB', async () => {
    const { app, runCommand } = setup();
    const query = '{ "find": "orders", "filter": { "status": "pending" } }';
    await request(app).post('/api/databases/mongodb/query').send({ query, maxRows: 5 }).expect(200);
    expect(runCommand).toHaveBeenCalledWith(
      { find: 'orders', filter: { status: 'pending' } },
      { maxRows: 5, timeoutMs: 10_000 },
    );
  });

  it.each([
    ['an empty query', { query: '   ' }],
    ['a missing query', {}],
    ['too many rows', { query: 'SELECT 1', maxRows: 1_001 }],
    ['a time limit that is too long', { query: 'SELECT 1', timeoutMs: 60_000 }],
  ])('rejects %s before reaching a database', async (_name, body) => {
    const { app, runQuery } = setup();
    const response = await request(app).post('/api/databases/postgres/query').send(body);
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    expect(runQuery).not.toHaveBeenCalled();
  });

  it('rejects bodies that another website could send without permission', async () => {
    const { app, runQuery } = setup();
    for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
      const response = await request(app)
        .post('/api/databases/postgres/query')
        .set('Content-Type', type)
        .send('{"query":"SELECT 1"}');
      expect(response.status).toBe(415);
    }
    expect(runQuery).not.toHaveBeenCalled();
  });

  it('returns 400 for malformed JSON and an unknown engine', async () => {
    const { app } = setup();
    await request(app).post('/api/databases/postgres/query').type('json').send('{oops').expect(400);
    await request(app).post('/api/databases/oracle/query').send({ query: 'SELECT 1' }).expect(400);
  });

  it.each([
    [422, new QueryRejectedError('syntax error', { code: '42601', position: 3 })],
    [504, new QueryTimeoutError(100)],
    [503, new DatabaseUnavailableError('gone')],
  ])('maps a database failure to HTTP %i', async (status, error) => {
    const { app, runQuery } = setup();
    runQuery.mockRejectedValueOnce(error);
    const response = await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT 1' });
    expect(response.status).toBe(status);
    expect(response.body).toMatchObject({
      error: {
        code: error.code,
        message: error.message,
        execution: { engine: 'postgres', queryId: expect.any(String) as string, databaseDurationMs: null },
      },
    });
    if (error instanceof QueryRejectedError) {
      expect(response.body).toMatchObject({ error: { database: { code: '42601', position: 3 } } });
    }
  });

  it.each([
    ['postgres', 'DROP TABLE orders', 'UNSUPPORTED_OPERATION'],
    ['postgres', 'SELECT 1; SELECT 2', 'MULTIPLE_STATEMENTS'],
    ['mongodb', '{"aggregate":"orders","pipeline":[{"$out":"copy"}]}', 'UNSUPPORTED_OPERATION'],
  ])('refuses an unsafe %s query without calling the database', async (engine, query, code) => {
    const { app, runQuery, runCommand } = setup();
    const response = await request(app).post(`/api/databases/${engine}/query`).send({ query });
    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ error: { code, execution: { engine } } });
    expect(runQuery).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('refuses a query when too many are running, and accepts one again afterwards', async () => {
    const { runCommand } = setup();
    let finish = () => undefined as void;
    const running = new Promise<void>((resolve) => (finish = resolve));
    const runQuery = vi.fn(() => running.then(() => pgResult));
    const queryService = new QueryService({ postgres: { runQuery }, mongodb: { runCommand } }, 1);
    const limits = { maxRows: 1, timeoutMs: 1_000 };

    const first = queryService.run('postgres', 'SELECT 1', limits);
    await vi.waitFor(() => expect(runQuery).toHaveBeenCalledTimes(1));
    await expect(queryService.run('postgres', 'SELECT 1', limits)).rejects.toMatchObject({
      statusCode: 429,
      code: 'TOO_MANY_QUERIES',
    });
    // The limit is per database, so MongoDB is not affected.
    await queryService.run('mongodb', '{"find":"orders"}', limits);

    finish();
    await first;
    await expect(queryService.run('postgres', 'SELECT 1', limits)).resolves.toMatchObject({ rowCount: 1 });
  });
});

describe('GET /api/databases/:engine/operations', () => {
  it('lists what each database accepts', async () => {
    const { app } = setup();
    const postgres = await request(app).get('/api/databases/postgres/operations').expect(200);
    expect(postgres.body).toMatchObject({ engine: 'postgres', limits: { maxRows: { max: 1_000 } } });
    const mongodb = await request(app).get('/api/databases/mongodb/operations').expect(200);
    expect(JSON.stringify(mongodb.body)).toContain('countDocuments');
    await request(app).get('/api/databases/oracle/operations').expect(400);
  });

  it('gives only examples that the engine really accepts', async () => {
    const { app } = setup();
    for (const engine of ['postgres', 'mongodb']) {
      const response = await request(app).get(`/api/databases/${engine}/operations`);
      for (const { query } of (response.body as { examples: { query: string }[] }).examples) {
        await request(app).post(`/api/databases/${engine}/query`).send({ query }).expect(200);
      }
    }
  });
});
