import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { MemoryMetadataStore } from '../../src/metadata/memory-metadata-store.js';
import { HistoryService, planMetrics } from '../../src/services/history.service.js';
import { QueryService } from '../../src/services/query.service.js';
import type { Benchmark } from '../../src/types/benchmark.js';
import type { HistoryPage, SavedQuery } from '../../src/types/history.js';
import type { AdapterResult, PostgresRows } from '../../src/types/query.js';
import { QueryRejectedError } from '../../src/utils/app-error.js';
import { parsePostgresPlan } from '../../src/plans/postgres-plan-parser.js';
import { loadPlanFixture } from '../helpers/plan-fixtures.js';
import { createTestApp } from '../helpers/create-test-app.js';

const rows: AdapterResult<PostgresRows> = {
  engine: 'postgres',
  durationMs: 2.5,
  truncated: true,
  truncationReason: 'row_limit',
  columns: [{ name: 'n', type: 'int4' }],
  rows: [['1'], ['2']],
};

function setup() {
  const runQuery = vi.fn((sql: string) =>
    sql.includes('broken') ? Promise.reject(new QueryRejectedError('syntax error at or near "broken"', { code: '42601', position: 8 })) : Promise.resolve(rows),
  );
  const historyService = new HistoryService(new MemoryMetadataStore());
  const queryService = new QueryService({ postgres: { runQuery }, mongodb: { runCommand: vi.fn() } });
  return { app: createTestApp({ queryService, historyService }), historyService };
}

const plan = parsePostgresPlan(loadPlanFixture('postgres', 'seq-scan-selective').plan, 'actual');

describe('the history service', () => {
  it('records successes and failures, newest first, and passes errors on', async () => {
    const history = new HistoryService(new MemoryMetadataStore(), () => new Date('2026-12-22T10:00:00Z'));
    await history.track('postgres', 'run', null, 'SELECT 1', () => Promise.resolve({ queryId: 'a', applicationDurationMs: 4, rowCount: 1 }));
    await expect(history.track('mongodb', 'explain', 'actual', '{}', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    const page = await history.list({ limit: 10, offset: 0 });
    expect(page).toMatchObject({ total: 2, storage: 'memory', retention: 10_000 });
    expect(page.entries.map(({ action, status }) => `${action}:${status}`)).toEqual(['explain:failed', 'run:succeeded']);
    expect(page.entries[0]).toMatchObject({ error: { code: 'INTERNAL_ERROR' }, durationMs: null, durationMeasurement: null });
    expect(page.entries[1]).toMatchObject({ id: 'a', durationMs: 4, durationMeasurement: 'application', rowCount: 1, hasPlan: false });
  });

  it('keeps the plan of an explain, with its metrics, and returns it', async () => {
    const history = new HistoryService(new MemoryMetadataStore());
    const result = { queryId: 'p1', engine: 'postgres' as const, executedAt: '', applicationDurationMs: 3, databaseDurationMs: 0.4, mode: 'actual' as const, plan };
    await history.track('postgres', 'explain', 'actual', 'SELECT', () => Promise.resolve(result));
    const entry = await history.get('p1');
    expect(entry).toMatchObject({ hasPlan: true, databaseDurationMs: 0.4, metrics: planMetrics(plan) });
    expect(entry.metrics).toMatchObject({ steps: plan.nodes.length, sharedHit: expect.any(Number) as number });
    expect((await history.plan('p1')).plan.nodes).toHaveLength(plan.nodes.length);
  });

  it('records a benchmark by its median, in its own kind of time', async () => {
    const history = new HistoryService(new MemoryMetadataStore());
    const benchmark = {
      id: '11111111-1111-4111-8111-111111111111',
      status: 'done',
      error: null,
      config: { engine: 'postgres', query: 'SELECT 1', measurement: 'database', warmupRuns: 2, measuredRuns: 10, timeoutMs: 1000, dataset: 'small' },
      environment: { startedAt: '2026-12-22T10:00:00.000Z' },
      statistics: { medianMs: 0.3, p95Ms: 0.5, meanMs: 0.33, minMs: 0.2, maxMs: 0.6 },
      fingerprint: { rowCount: 7, truncated: false },
    } as unknown as Benchmark;
    await history.recordBenchmark(benchmark);
    const [entry] = (await history.list({ limit: 1, offset: 0 })).entries;
    expect(entry).toMatchObject({ action: 'benchmark', durationMs: 0.3, durationMeasurement: 'database', rowCount: 7, benchmarkId: benchmark.id, metrics: { p95Ms: 0.5, measuredRuns: 10 } });
  });

  it('filters, searches, pages, deletes and clears', async () => {
    const history = new HistoryService(new MemoryMetadataStore());
    for (const query of ['SELECT a', 'SELECT b', 'select A2']) await history.track('postgres', 'run', null, query, () => Promise.resolve({}));
    await history.track('mongodb', 'advise', 'actual', '{"find":"orders"}', () => Promise.resolve({ recommendations: [1, 2] }));
    expect((await history.list({ engine: 'mongodb', limit: 10, offset: 0 })).entries[0]?.metrics.recommendations).toBe(2);
    expect((await history.list({ search: 'a', limit: 10, offset: 0 })).total).toBe(2);
    const second = await history.list({ limit: 2, offset: 2 });
    expect(second).toMatchObject({ total: 4, offset: 2 });
    expect(second.entries.map(({ query }) => query)).toEqual(['SELECT b', 'SELECT a']);
    await history.delete(second.entries[0]?.id ?? '');
    await expect(history.delete('missing')).rejects.toThrow('No history entry');
    expect(await history.clear('postgres')).toBe(2);
    expect((await history.list({ limit: 10, offset: 0 })).total).toBe(1);
  });

  it('keeps recording when the store fails', async () => {
    const store = new MemoryMetadataStore();
    store.addHistory = () => Promise.reject(new Error('down'));
    const history = new HistoryService(store);
    await expect(history.track('postgres', 'run', null, 'SELECT 1', () => Promise.resolve({ rowCount: 1 }))).resolves.toEqual({ rowCount: 1 });
  });

  it('keeps only the newest entries, pruning as it goes', async () => {
    const history = new HistoryService(new MemoryMetadataStore(), () => new Date(), 50);
    for (let index = 0; index < 120; index += 1) await history.track('postgres', 'run', null, `SELECT ${index}`, () => Promise.resolve({}));
    const page = await history.list({ limit: 200, offset: 0 });
    expect(page.total).toBeLessThanOrEqual(70);
    expect(page.entries[0]?.query).toBe('SELECT 119');
  });
});

describe('the history API', () => {
  it('lists what the query API ran, with the numbers it returned', async () => {
    const { app } = setup();
    const ran = await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT n FROM t' }).expect(200);
    await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT broken' }).expect(422);
    const listed = await request(app).get('/api/history').expect(200);
    const page = listed.body as HistoryPage;
    expect(page).toMatchObject({ total: 2, limit: 50, offset: 0, storage: 'memory' });
    const [failed, succeeded] = page.entries;
    expect(succeeded).toMatchObject({ id: (ran.body as { queryId: string }).queryId, action: 'run', status: 'succeeded', rowCount: 2, truncated: true, durationMs: 2.5 });
    expect(failed).toMatchObject({ status: 'failed', error: { code: 'QUERY_REJECTED' } });
    await request(app).get(`/api/history/${succeeded?.id ?? ''}`).expect(200);
    await request(app).get(`/api/history/${succeeded?.id ?? ''}/plan`).expect(404);
    await request(app).delete(`/api/history/${succeeded?.id ?? ''}`).expect(204);
    await request(app).get(`/api/history/${succeeded?.id ?? ''}`).expect(404);
  });

  it('validates filters and clears', async () => {
    const { app } = setup();
    await request(app).post('/api/databases/postgres/query').send({ query: 'SELECT 1' }).expect(200);
    expect(((await request(app).get('/api/history?engine=mongodb')).body as HistoryPage).entries).toEqual([]);
    expect(((await request(app).get('/api/history?search=select&action=run&status=succeeded&limit=1&offset=0')).body as HistoryPage).total).toBe(1);
    for (const bad of ['limit=0', 'limit=201', 'offset=-1', 'engine=oracle', 'action=drop', 'other=1']) await request(app).get(`/api/history?${bad}`).expect(400);
    await request(app).get('/api/history/not-a-uuid').expect(400);
    expect((await request(app).delete('/api/history').expect(200)).body).toEqual({ deleted: 1 });
  });

  it('saves, lists and deletes queries, refusing duplicate names', async () => {
    const { app } = setup();
    const created = await request(app).post('/api/saved-queries').send({ name: 'Orders of 42', engine: 'postgres', query: 'SELECT 1' }).expect(201);
    await request(app).post('/api/saved-queries').send({ name: 'Orders of 42', engine: 'postgres', query: 'SELECT 2' }).expect(409);
    await request(app).post('/api/saved-queries').send({ name: 'Orders of 42', engine: 'mongodb', query: '{}' }).expect(201);
    await request(app).post('/api/saved-queries').send({ name: '', engine: 'postgres', query: 'SELECT 1' }).expect(400);
    expect(((await request(app).get('/api/saved-queries?engine=postgres')).body as SavedQuery[]).map(({ name }) => name)).toEqual(['Orders of 42']);
    await request(app).delete(`/api/saved-queries/${(created.body as SavedQuery).id}`).expect(204);
    await request(app).delete(`/api/saved-queries/${(created.body as SavedQuery).id}`).expect(404);
  });
});
