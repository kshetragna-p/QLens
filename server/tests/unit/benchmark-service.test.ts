import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { BenchmarkService } from '../../src/services/benchmark.service.js';
import { IndexManagementService } from '../../src/services/index-management.service.js';
import type { Benchmark } from '../../src/types/benchmark.js';
import type { PlanResult } from '../../src/types/plan.js';
import { ExclusiveActivity } from '../../src/utils/exclusive-activity.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { loadPlanFixture } from '../helpers/plan-fixtures.js';
import { parsePostgresPlan } from '../../src/plans/postgres-plan-parser.js';

const plan = parsePostgresPlan(loadPlanFixture('postgres', 'seq-scan-selective').plan, 'actual');
const up = { status: 'up' as const, engine: 'postgres' as const, version: '16.15', database: 'qlens', latencyMs: 1, pool: { total: 1, idle: 1, waiting: 0 } };

function setup({ orders = '10000', durations = [] as number[], truncated = false, slowProfileMs = 1 } = {}) {
  let call = 0;
  const postgres = {
    checkHealth: vi.fn(() => Promise.resolve(up)),
    measure: vi.fn(() => Promise.resolve({ executionTimeMs: durations[call++] ?? 1, planningTimeMs: 0.1, sharedHit: 5, sharedRead: 0 })),
    runQuery: vi.fn((sql: string) =>
      Promise.resolve({
        engine: 'postgres' as const,
        columns: [{ name: sql.includes('count(*)') ? 'count' : 'id', type: 'int8' }],
        rows: sql.includes('count(*)') ? [[orders]] : [['1'], ['2']],
        durationMs: 2,
        truncated,
        truncationReason: truncated ? ('row_limit' as const) : null,
      }),
    ),
  };
  const queryService = {
    explain: vi.fn(() =>
      Promise.resolve({ queryId: 'q', engine: 'postgres', executedAt: '', applicationDurationMs: slowProfileMs, databaseDurationMs: slowProfileMs, mode: 'actual', plan } as PlanResult),
    ),
  };
  const schemaService = { getSchema: () => Promise.resolve({ engine: 'postgres' as const, tables: [] }) };
  const activity = new ExclusiveActivity();
  const unused = vi.fn();
  const service = new BenchmarkService(
    { postgres, mongodb: { runCommand: unused, explain: unused, checkHealth: unused } } as unknown as ConstructorParameters<typeof BenchmarkService>[0],
    queryService,
    schemaService,
    activity,
  );
  return { service, postgres, queryService, activity };
}

const config = { engine: 'postgres' as const, query: 'SELECT id FROM orders WHERE customer_id = 42', measurement: 'database' as const, warmupRuns: 2, measuredRuns: 5, timeoutMs: 1000, dataset: 'small' as const };

async function finished(service: BenchmarkService, id: string): Promise<Benchmark> {
  await vi.waitFor(() => expect(service.get(id).status).not.toBe('running'));
  return service.get(id);
}

describe('running a benchmark', () => {
  it('profiles, warms up, then measures runs one at a time, and summarizes only measured runs', async () => {
    const { service, postgres, queryService } = setup({ durations: [100, 100, 5, 3, 1, 2, 4] });
    const benchmark = await finished(service, service.start(config).id);
    expect(benchmark.status).toBe('done');
    expect(queryService.explain).toHaveBeenCalledWith('postgres', config.query, 'actual', 1000);
    expect(postgres.measure).toHaveBeenCalledTimes(7);
    expect(benchmark.runs.map(({ phase, number, durationMs }) => `${phase}${number}:${durationMs}`)).toEqual([
      'warmup1:100', 'warmup2:100', 'measured1:5', 'measured2:3', 'measured3:1', 'measured4:2', 'measured5:4',
    ]);
    // The two slow warm-ups are not in the statistics.
    expect(benchmark.statistics).toMatchObject({ count: 5, medianMs: 3, maxMs: 5, minMs: 1 });
    expect(benchmark.environment).toMatchObject({ databaseVersion: '16.15', dataset: { size: 'small', orders: 10_000 } });
    expect(benchmark.work).toMatchObject({ rowsRead: 10_000 });
    expect(benchmark.fingerprint).toMatchObject({ rowCount: 2, columns: ['id'], truncated: false });
  });

  it('measures application time from the query runner, never from the database', async () => {
    const { service, postgres } = setup();
    const benchmark = await finished(service, service.start({ ...config, measurement: 'application' }).id);
    expect(postgres.measure).not.toHaveBeenCalled();
    expect(benchmark.runs.every(({ durationMs }) => durationMs === 2)).toBe(true);
  });

  it('refuses application time for a result too large to read whole', async () => {
    const { service } = setup({ truncated: true });
    const benchmark = await finished(service, service.start({ ...config, measurement: 'application' }).id);
    expect(benchmark).toMatchObject({ status: 'failed', error: { code: 'RESULT_TOO_LARGE_TO_BENCHMARK' } });
  });

  it('refuses another dataset than the one asked for', async () => {
    const { service, postgres } = setup({ orders: '100000' });
    const benchmark = await finished(service, service.start(config).id);
    expect(benchmark.error).toMatchObject({ code: 'DATASET_MISMATCH', message: expect.stringContaining('npm run db:seed small postgres') as string });
    expect(postgres.measure).not.toHaveBeenCalled();
  });

  it('refuses a benchmark that would take too long, before running it', async () => {
    // 30 s a run, times 7 runs, is over the 180 s limit.
    const { service, postgres } = setup({ slowProfileMs: 30_000 });
    const benchmark = await finished(service, service.start(config).id);
    expect(benchmark.error?.code).toBe('BENCHMARK_TOO_LONG');
    expect(postgres.measure).not.toHaveBeenCalled();
  });

  it('stops after the current run when cancelled', async () => {
    const { service, postgres } = setup();
    let release = () => undefined as void;
    postgres.measure.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ executionTimeMs: 1, planningTimeMs: 0, sharedHit: 0, sharedRead: 0 }))));
    const { id } = service.start(config);
    await vi.waitFor(() => expect(postgres.measure).toHaveBeenCalled());
    service.cancel(id);
    release();
    const benchmark = await finished(service, id);
    expect(benchmark.status).toBe('cancelled');
    expect(benchmark.runs).toHaveLength(1);
    expect(benchmark.statistics).toBeNull();
  });
});

describe('nothing overlaps', () => {
  it('refuses a second benchmark, and an index change, while one runs', async () => {
    const { service, postgres, activity } = setup();
    let release = () => undefined as void;
    postgres.measure.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ executionTimeMs: 1, planningTimeMs: 0, sharedHit: 0, sharedRead: 0 }))));
    const { id } = service.start(config);
    expect(() => service.start(config)).toThrow('A benchmark is running');

    const indexes = new IndexManagementService({}, { getSchema: () => Promise.reject(new Error('unused')) }, Date.now, activity);
    await expect(indexes.apply('postgres', 'token')).rejects.toThrow('A benchmark is running');

    release();
    await finished(service, id);
    expect(activity.running).toBeNull();
    expect(service.start(config).status).toBe('running');
  });

  it('releases the lock after a failure', async () => {
    const { service, activity, queryService } = setup();
    queryService.explain.mockRejectedValueOnce(new Error('broken'));
    await finished(service, service.start(config).id);
    expect(activity.running).toBeNull();
  });
});

describe('the benchmark API', () => {
  it('starts with 202, applies defaults, and refuses values over the limits', async () => {
    const { service } = setup();
    const app = createTestApp({ benchmarkService: service });
    const response = await request(app).post('/api/benchmarks').send({ engine: 'postgres', query: 'SELECT 1', dataset: 'small' }).expect(202);
    expect((response.body as Benchmark).config).toMatchObject({ measurement: 'database', warmupRuns: 3, measuredRuns: 20, timeoutMs: 10_000 });
    await finished(service, (response.body as Benchmark).id);

    for (const body of [
      { engine: 'postgres', query: 'SELECT 1', dataset: 'small', measuredRuns: 101 },
      { engine: 'postgres', query: 'SELECT 1', dataset: 'small', measuredRuns: 4 },
      { engine: 'postgres', query: 'SELECT 1', dataset: 'small', warmupRuns: 21 },
      { engine: 'postgres', query: 'SELECT 1', dataset: 'small', timeoutMs: 60_000 },
      { engine: 'postgres', query: 'SELECT 1', dataset: 'huge' },
      { engine: 'postgres', query: 'SELECT 1', dataset: 'small', measurement: 'both' },
      { engine: 'postgres', query: 'SELECT 1', dataset: 'small', extra: true },
    ]) {
      await request(app).post('/api/benchmarks').send(body).expect(400);
    }
  });

  it('reports progress, lists, compares and returns 404 for unknown IDs', async () => {
    const { service } = setup();
    const app = createTestApp({ benchmarkService: service });
    const first = await finished(service, service.start(config).id);
    const second = await finished(service, service.start(config).id);
    await request(app).get(`/api/benchmarks/${first.id}`).expect(200);
    expect(((await request(app).get('/api/benchmarks')).body as Benchmark[]).map(({ id }) => id)).toEqual([second.id, first.id]);
    const comparison = await request(app).post('/api/benchmarks/compare').send({ beforeId: first.id, afterId: second.id }).expect(200);
    expect(comparison.body).toMatchObject({ beforeId: first.id, equivalence: { status: 'identical' } });
    await request(app).get(`/api/benchmarks/${crypto.randomUUID()}`).expect(404);
    await request(app).get('/api/benchmarks/not-an-id').expect(400);
  });
});
