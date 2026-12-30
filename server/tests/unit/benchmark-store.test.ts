import { describe, expect, it, vi } from 'vitest';
import { MemoryMetadataStore } from '../../src/metadata/memory-metadata-store.js';
import { planForStorage, tagMatches, withoutRaw, MAX_STORED_PLAN_BYTES } from '../../src/metadata/metadata-store.js';
import { parsePostgresPlan } from '../../src/plans/postgres-plan-parser.js';
import { BenchmarkService } from '../../src/services/benchmark.service.js';
import type { PlanResult } from '../../src/types/plan.js';
import { ExclusiveActivity } from '../../src/utils/exclusive-activity.js';
import { loadPlanFixture } from '../helpers/plan-fixtures.js';

const plan = parsePostgresPlan(loadPlanFixture('postgres', 'seq-scan-selective').plan, 'actual');
const up = { status: 'up' as const, engine: 'postgres' as const, version: '16.15', database: 'qlens', latencyMs: 1, pool: { total: 1, idle: 1, waiting: 0 } };

function setup() {
  const store = new MemoryMetadataStore();
  const history = { recordBenchmark: vi.fn(() => Promise.resolve()) };
  const postgres = {
    checkHealth: () => Promise.resolve(up),
    measure: () => Promise.resolve({ executionTimeMs: 1, planningTimeMs: 0.1, sharedHit: 5, sharedRead: 0 }),
    runQuery: (sql: string) =>
      Promise.resolve({ engine: 'postgres' as const, columns: [{ name: 'count', type: 'int8' }], rows: sql.includes('count(*)') ? [['10000']] : [['1']], durationMs: 2, truncated: false, truncationReason: null }),
  };
  const queryService = { explain: () => Promise.resolve({ queryId: 'q', engine: 'postgres', executedAt: '', applicationDurationMs: 1, databaseDurationMs: 1, mode: 'actual', plan } as PlanResult) };
  const unused = vi.fn();
  const service = new BenchmarkService(
    { postgres, mongodb: { runCommand: unused, explain: unused, checkHealth: unused } } as unknown as ConstructorParameters<typeof BenchmarkService>[0],
    queryService,
    { getSchema: () => Promise.resolve({ engine: 'postgres' as const, tables: [] }) },
    new ExclusiveActivity(),
    store,
    history,
  );
  return { service, store, history };
}

const config = (tag?: string) => ({ engine: 'postgres' as const, query: 'SELECT 1', measurement: 'database' as const, warmupRuns: 0, measuredRuns: 5, timeoutMs: 1000, dataset: 'small' as const, ...(tag ? { tag } : {}) });

describe('stored benchmarks', () => {
  it('are kept without raw plan output, recorded in history, and found after leaving memory', async () => {
    const { service, store, history } = setup();
    const { id } = service.start(config('lab:seq:small:before'));
    await vi.waitFor(async () => expect(await store.getBenchmark(id)).not.toBeNull());
    const kept = await store.getBenchmark(id);
    expect(kept?.status).toBe('done');
    expect(kept?.plan?.raw).toBeNull();
    expect(history.recordBenchmark).toHaveBeenCalledWith(expect.objectContaining({ id }));
    // A restart: a new service on the same store.
    const restarted = new BenchmarkService(
      {} as ConstructorParameters<typeof BenchmarkService>[0],
      { explain: vi.fn() },
      { getSchema: vi.fn() },
      new ExclusiveActivity(),
      store,
    );
    expect((await restarted.find(id)).statistics?.count).toBe(5);
    expect((await restarted.compare(id, id)).verdict).toBe('no clear difference');
    await expect(restarted.find('00000000-0000-4000-8000-000000000000')).rejects.toThrow('No benchmark');
  });

  it('are listed and deleted by tag, exactly or by prefix', async () => {
    const { service, store } = setup();
    for (const tag of ['lab:seq:small:before', 'lab:seq:small:after', 'lab:join:small:before']) {
      const { id } = service.start(config(tag));
      await vi.waitFor(async () => expect(await store.getBenchmark(id)).not.toBeNull());
    }
    expect((await service.list({ tag: 'lab:seq:' })).map(({ config: { tag } }) => tag)).toEqual(['lab:seq:small:after', 'lab:seq:small:before']);
    expect(await service.list({ tag: 'lab:join:small:before' })).toHaveLength(1);
    expect(await service.deleteTagged('lab:seq:')).toBe(2);
    expect(await service.list({ tag: 'lab:' })).toHaveLength(1);
  });

  it('report the loaded dataset', async () => {
    expect(await setup().service.dataset('postgres')).toEqual({ size: 'small', orders: 10_000 });
  });
});

describe('storage helpers', () => {
  it('match tags exactly or by a prefix ending in a colon', () => {
    expect(tagMatches('lab:a:small', 'lab:a:')).toBe(true);
    expect(tagMatches('lab:a:small', 'lab:a')).toBe(false);
    expect(tagMatches(undefined, 'lab:')).toBe(false);
  });

  it('drop raw output only from plans too large to keep whole', () => {
    const result = { queryId: 'q', engine: 'postgres', executedAt: '', applicationDurationMs: 1, databaseDurationMs: 1, mode: 'actual', plan } as PlanResult;
    expect(planForStorage(result)).toBe(result);
    const huge = { ...result, plan: { ...plan, raw: 'x'.repeat(MAX_STORED_PLAN_BYTES) } } as PlanResult;
    expect(planForStorage(huge).plan.raw).toBeNull();
    expect(withoutRaw(result).plan.nodes.every(({ raw }) => Object.keys(raw).length === 0)).toBe(true);
  });
});
