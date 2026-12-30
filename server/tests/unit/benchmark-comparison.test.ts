import { describe, expect, it } from 'vitest';
import { compareBenchmarks, compareResults, diffOperations } from '../../src/benchmark/comparison.js';
import { canonicalJson, fingerprint } from '../../src/benchmark/fingerprint.js';
import { summarize } from '../../src/benchmark/statistics.js';
import type { Benchmark } from '../../src/types/benchmark.js';
import type { ExecutionPlan } from '../../src/types/plan.js';

function benchmark(durations: number[], changes: Partial<Benchmark> & { query?: string } = {}): Benchmark {
  const { query = 'SELECT 1', ...rest } = changes;
  return {
    id: crypto.randomUUID(),
    status: 'done',
    progress: { phase: 'finished', completed: durations.length, total: durations.length },
    error: null,
    config: { engine: 'postgres', query, measurement: 'database', warmupRuns: 2, measuredRuns: durations.length, timeoutMs: 10_000, dataset: 'small' },
    environment: { databaseVersion: '16.15', dataset: { size: 'small', orders: 10_000 }, indexes: [], startedAt: '', finishedAt: '' },
    resolutionMs: 0.001,
    plan: null,
    work: null,
    runs: durations.map((durationMs, index) => ({ number: index + 1, phase: 'measured', durationMs, startedAt: '', planningTimeMs: null, sharedHit: null, sharedRead: null })),
    statistics: summarize(durations),
    fingerprint: fingerprint([['1']], ['?column?'], false),
    ...rest,
  };
}

const repeat = (value: number, times = 10, jitter = 0.01) => Array.from({ length: times }, (_, index) => value + index * jitter);

describe('the comparison formulas', () => {
  it('report an improvement: negative difference, negative percent change, speedup above 1', () => {
    const result = compareBenchmarks(benchmark(repeat(10)), benchmark(repeat(2)));
    // Medians: 10.045 and 2.045.
    expect(result.medianBeforeMs).toBeCloseTo(10.045, 12);
    expect(result.medianAfterMs).toBeCloseTo(2.045, 12);
    expect(result.differenceMs).toBeCloseTo(-8, 12);
    expect(result.percentChange).toBeCloseTo((-8 / 10.045) * 100, 10);
    expect(result.speedup).toBeCloseTo(10.045 / 2.045, 10);
    expect(result.verdict).toBe('faster');
  });

  it('report a regression: positive difference and percent change, speedup below 1', () => {
    const result = compareBenchmarks(benchmark(repeat(2)), benchmark(repeat(3)));
    expect(result.differenceMs).toBeCloseTo(1, 12);
    expect(result.percentChange).toBeCloseTo(48.899755501222494, 10);
    expect(result.speedup).toBeCloseTo(2.045 / 3.045, 10);
    expect(result.verdict).toBe('slower');
  });

  it('call it no clear difference when the runs overlap', () => {
    const result = compareBenchmarks(benchmark([10, 11, 12, 13, 14, 10.5, 11.5, 12.5]), benchmark([10.2, 11.2, 12.2, 13.2, 14.2, 10.7, 11.7, 12.7]));
    expect(result.significance.pValue).toBeGreaterThan(0.05);
    expect(result.verdict).toBe('no clear difference');
  });

  it('never divides by zero', () => {
    const fromZero = compareBenchmarks(benchmark(repeat(0, 10, 0)), benchmark(repeat(1, 10, 0)));
    // Before 0 ms: the change in percent is undefined, the ratio is 0 / 1 = 0.
    expect(fromZero).toMatchObject({ percentChange: null, speedup: 0, differenceMs: 1 });
    expect(fromZero.notes[0]).toContain('percentage change cannot be computed');

    const toZero = compareBenchmarks(benchmark(repeat(1, 10, 0), { resolutionMs: 1 }), benchmark(repeat(0, 10, 0), { resolutionMs: 1 }));
    expect(toZero).toMatchObject({ percentChange: -100, speedup: null });
    expect(toZero.notes.join(' ')).toContain('speedup ratio cannot be computed');

    const bothZero = compareBenchmarks(benchmark(repeat(0, 10, 0)), benchmark(repeat(0, 10, 0)));
    expect(bothZero).toMatchObject({ percentChange: null, speedup: null, verdict: 'below resolution', differenceMs: 0 });
  });

  it('warns about few runs and about medians near the resolution', () => {
    const result = compareBenchmarks(benchmark([5, 5.1, 5.2, 5.3, 5.4]), benchmark([0.004, 0.005, 0.006, 0.005, 0.004]));
    expect(result.notes.join(' ')).toContain('fewer than 8 runs');
    expect(result.notes.join(' ')).toContain('within 10 steps of the 0.001 ms resolution');
  });
});

describe('comparability', () => {
  it.each([
    ['measurement', { config: { ...benchmark([1]).config, measurement: 'application' as const } }, 'measurement differs'],
    ['engine', { config: { ...benchmark([1]).config, engine: 'mongodb' as const } }, 'database differs'],
    ['warm-ups', { config: { ...benchmark([1]).config, warmupRuns: 5 } }, 'warm-up'],
    ['dataset', { environment: { ...benchmark([1]).environment, dataset: { size: 'medium' as const, orders: 100_000 } } }, 'dataset differs'],
    ['version', { environment: { ...benchmark([1]).environment, databaseVersion: '17.12' } }, 'version differs'],
    ['status', { status: 'cancelled' as const }, 'finished'],
  ])('refuses a different %s', (_label, change, message) => {
    const before = benchmark(repeat(1));
    const after = benchmark(repeat(1), change);
    // The changed config was built from a one-run benchmark: match the run count.
    after.config.measuredRuns = 10;
    expect(() => compareBenchmarks(before, after)).toThrow(message);
  });

  it('accepts a different query, and says so', () => {
    expect(compareBenchmarks(benchmark(repeat(1)), benchmark(repeat(1), { query: 'SELECT  1 ' })).queryChanged).toBe(false);
    expect(compareBenchmarks(benchmark(repeat(1)), benchmark(repeat(1), { query: 'SELECT 2' })).queryChanged).toBe(true);
  });
});

describe('plan and index changes', () => {
  const plan = (operations: [string, string | null, string | null][]) =>
    ({ nodes: operations.map(([operation, index, relation]) => ({ operation, index, relation })) }) as unknown as ExecutionPlan;

  it('diffs plan steps as multisets', () => {
    const before = plan([['Limit', null, null], ['Sort', null, null], ['Seq Scan', null, 'orders']]);
    const after = plan([['Limit', null, null], ['Index Scan Backward', 'by_customer', 'orders']]);
    expect(diffOperations(before, after)).toEqual({ removed: ['Sort', 'Seq Scan on orders'], added: ['Index Scan Backward using by_customer on orders'], unchanged: ['Limit'] });
    expect(diffOperations(plan([['Seq Scan', null, 'a'], ['Seq Scan', null, 'a']]), plan([['Seq Scan', null, 'a']]))).toEqual({ removed: ['Seq Scan on a'], added: [], unchanged: ['Seq Scan on a'] });
  });

  it('lists indexes added and removed between the two', () => {
    const index = { target: 'orders', name: 'by_customer', definition: '' };
    const result = compareBenchmarks(benchmark(repeat(1)), benchmark(repeat(1), { environment: { ...benchmark([1]).environment, indexes: [index] } }));
    expect(result.indexes).toEqual({ added: [index], removed: [] });
  });
});

describe('result equivalence', () => {
  const rows = [['1', 'a'], ['2', 'b'], ['3', null]];

  it('identical, same rows in another order, or different', () => {
    expect(compareResults(fingerprint(rows, ['id', 'x'], false), fingerprint(rows, ['id', 'x'], false)).status).toBe('identical');
    expect(compareResults(fingerprint(rows, ['id', 'x'], false), fingerprint([...rows].reverse(), ['id', 'x'], false)).status).toBe('same-rows-different-order');
    expect(compareResults(fingerprint(rows, ['id', 'x'], false), fingerprint([['1', 'a'], ['2', 'b'], ['3', '']], ['id', 'x'], false)).status).toBe('different');
    expect(compareResults(fingerprint(rows, ['id', 'x'], false), fingerprint(rows.slice(1), ['id', 'x'], false)).detail).toBe('3 rows before, 2 after.');
    expect(compareResults(fingerprint(rows, ['id', 'x'], false), fingerprint(rows, ['id', 'y'], false)).status).toBe('different');
  });

  it('unverified when a result was too large to read whole, or missing', () => {
    expect(compareResults(fingerprint(rows, null, true), fingerprint(rows, null, false)).status).toBe('unverified');
    expect(compareResults(null, fingerprint(rows, null, false)).status).toBe('unverified');
  });

  it('treats documents with the same fields in another order as equal', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { f: 2, e: 3 }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"e":3,"f":2}]},"b":1}');
    expect(fingerprint([{ a: 1, b: 2 }], null, false).orderedHash).toBe(fingerprint([{ b: 2, a: 1 }], null, false).orderedHash);
  });
});
