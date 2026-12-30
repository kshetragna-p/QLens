import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { toExplainable } from '../../src/adapters/mongodb/explain-runner.js';
import { QueryService } from '../../src/services/query.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { loadPlanFixture } from '../helpers/plan-fixtures.js';

const pgFixture = loadPlanFixture('postgres', 'seq-scan-selective');
const mongoFixture = loadPlanFixture('mongodb', 'classic-collscan');

function setup(postgresRaw: unknown = pgFixture.plan) {
  const explainPg = vi.fn(() => Promise.resolve({ raw: postgresRaw, durationMs: 2 }));
  const explainMongo = vi.fn(() => Promise.resolve({ raw: mongoFixture.plan, durationMs: 3 }));
  const unused = vi.fn();
  const queryService = new QueryService({
    postgres: { runQuery: unused, explain: explainPg },
    mongodb: { runCommand: unused, explain: explainMongo },
  });
  return { app: createTestApp({ queryService }), explainPg, explainMongo };
}

const post = (app: ReturnType<typeof setup>['app'], engine: string, body: object) =>
  request(app).post(`/api/databases/${engine}/explain`).send(body);

describe('POST /api/databases/:engine/explain', () => {
  it('returns an estimated plan by default, without a database time', async () => {
    const { app, explainPg } = setup(loadPlanFixture('postgres', 'estimated-join').plan);
    const response = await post(app, 'postgres', { query: 'SELECT 1' }).expect(200);
    expect(explainPg).toHaveBeenCalledWith('SELECT 1', 'estimated', 10_000);
    expect(response.body).toMatchObject({ engine: 'postgres', mode: 'estimated', databaseDurationMs: null, plan: { engine: 'postgres' } });
  });

  it('reports the database\'s own execution time for an actual plan', async () => {
    const { app } = setup();
    const response = await post(app, 'postgres', { query: 'SELECT 1', mode: 'actual' }).expect(200);
    expect(response.body).toMatchObject({ applicationDurationMs: 2, databaseDurationMs: 0.513, mode: 'actual' });
  });

  it('passes a parsed MongoDB command and returns its plan', async () => {
    const { app, explainMongo } = setup();
    const response = await post(app, 'mongodb', { query: '{"find":"orders","filter":{"customerId":42}}', mode: 'actual' }).expect(200);
    expect(explainMongo).toHaveBeenCalledWith({ find: 'orders', filter: { customerId: 42 } }, 'actual', 10_000);
    expect(response.body).toMatchObject({ databaseDurationMs: 6, plan: { summary: { totalDocsExamined: 10_000 } } });
  });

  it.each([
    ['postgres', 'EXPLAIN SELECT 1', /Leave out EXPLAIN/],
    ['postgres', 'SHOW work_mem', /Only a SELECT/],
    ['postgres', 'DELETE FROM orders', /DELETE is not supported/],
    ['postgres', 'SELECT 1; SELECT 2', /one statement/],
    ['mongodb', '{"aggregate":"orders","pipeline":[{"$merge":"x"}]}', /read-only/],
  ])('refuses %s %s before reaching the database', async (engine, query, message) => {
    const { app, explainPg, explainMongo } = setup();
    const response = await post(app, engine, { query, mode: 'actual' }).expect(422);
    expect((response.body as { error: { message: string } }).error.message).toMatch(message);
    expect(explainPg).not.toHaveBeenCalled();
    expect(explainMongo).not.toHaveBeenCalled();
  });

  it('refuses an unknown mode', async () => {
    const { app } = setup();
    await post(app, 'postgres', { query: 'SELECT 1', mode: 'guessed' }).expect(400);
  });

  it('still returns the raw output when a plan cannot be read', async () => {
    const { app } = setup({ unexpected: true });
    const response = await post(app, 'postgres', { query: 'SELECT 1', mode: 'actual' }).expect(200);
    expect(response.body).toMatchObject({ plan: { raw: { unexpected: true }, diagnostics: [{ code: 'PLAN_UNREADABLE' }] } });
  });
});

describe('toExplainable', () => {
  it('explains countDocuments as the aggregation the driver really sends', () => {
    expect(toExplainable({ countDocuments: 'orders', filter: { status: 'pending' }, skip: 2, limit: 5 }, 100)).toEqual({
      aggregate: 'orders',
      pipeline: [{ $match: { status: 'pending' } }, { $skip: 2 }, { $limit: 5 }, { $group: { _id: 1, n: { $sum: 1 } } }],
      cursor: {},
      maxTimeMS: 100,
    });
  });

  it('adds the time limit to find and aggregate', () => {
    expect(toExplainable({ find: 'orders', filter: {} }, 100)).toEqual({ find: 'orders', filter: {}, maxTimeMS: 100 });
    expect(toExplainable({ aggregate: 'orders', pipeline: [] }, 100)).toMatchObject({ cursor: {}, maxTimeMS: 100 });
  });
});
