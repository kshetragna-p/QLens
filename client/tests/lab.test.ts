import { describe, expect, it } from 'vitest';
import { sizeRows } from '../src/components/lab/SizeResults';
import { interviewStages } from '../src/components/lab/InterviewDemo';
import type { Benchmark, Comparison } from '../src/types/benchmark';
import type { ExecutionPlan } from '../src/types/plan';
import { checkPlan, classify, EXPERIMENTS, isAfter, labIndexName, labTag, latest } from '../src/utils/lab';

function plan(steps: { operation: string; relation?: string; index?: string; target?: string }[]): ExecutionPlan {
  return {
    nodes: steps.map((step, position) => ({
      id: String(position + 1),
      operation: step.operation,
      relation: step.relation ?? null,
      index: step.index ?? null,
      target: step.target ?? null,
    })),
  } as unknown as ExecutionPlan;
}

function benchmark(tag: string, startedAt: string, status: Benchmark['status'] = 'done', medianMs = 1, orders = 10_000): Benchmark {
  return {
    id: `${tag}-${startedAt}`,
    status,
    config: { tag },
    environment: { startedAt, dataset: { size: 'small', orders } },
    statistics: { medianMs },
  } as unknown as Benchmark;
}

const comparison = (verdict: Comparison['verdict']) => ({ verdict }) as Comparison;

describe('the lab experiments', () => {
  it('cover the six experiments the brief asks for, each complete', () => {
    expect(EXPERIMENTS.map(({ id }) => id)).toEqual(['pg-index-scan', 'pg-join', 'pg-sort', 'mongo-index-scan', 'mongo-compound', 'pg-sizes']);
    for (const experiment of EXPERIMENTS) {
      expect(experiment.problem && experiment.schema && experiment.query && experiment.expectedIssue).toBeTruthy();
      expect(experiment.before.length).toBeGreaterThan(0);
      expect(experiment.optimization.columns.length).toBeGreaterThan(0);
      expect(experiment.reasons.length).toBeGreaterThan(0);
      expect(experiment.explanation.length).toBeGreaterThan(0);
    }
    // MongoDB reports database time in whole milliseconds, so its experiments use round trips.
    expect(EXPERIMENTS.filter(({ engine }) => engine === 'mongodb').every(({ measurement }) => measurement === 'application')).toBe(true);
  });

  it('name indexes as the server does', () => {
    expect(labIndexName('postgres', 'orders', [{ name: 'customer_id', order: 'asc' }])).toBe('qlens_orders_customer_id_idx');
    expect(labIndexName('postgres', 'orders', [{ name: 'total_cents', order: 'desc' }])).toBe('qlens_orders_total_cents_desc_idx');
    expect(
      labIndexName('mongodb', 'orders', [
        { name: 'customerId', order: 'asc' },
        { name: 'orderedAt', order: 'desc' },
      ]),
    ).toBe('qlens_customerId_1_orderedAt_-1');
  });

  it('tag benchmarks by experiment, size and slot, and match tags only within a size', () => {
    expect(labTag('pg-join', 'medium', 'after')).toBe('lab:pg-join:medium:after');
    expect(labTag('pg-join', 'medium')).toBe('lab:pg-join:medium:');
    const list = [benchmark('lab:x:small:before', '2026-12-22T10:02:00Z', 'cancelled'), benchmark('lab:x:small:before', '2026-12-22T10:01:00Z')];
    expect(latest(list, 'lab:x:small:before')?.environment.startedAt).toBe('2026-12-22T10:01:00Z');
    expect(latest(list, 'lab:x:medium:before')).toBeNull();
  });

  it('count an after benchmark only if it started after the baseline', () => {
    const before = benchmark('b', '2026-12-22T10:00:00Z');
    expect(isAfter(before, benchmark('a', '2026-12-22T10:05:00Z'))).toBe(true);
    expect(isAfter(before, benchmark('a', '2026-12-22T09:55:00Z'))).toBe(false);
    expect(isAfter(null, benchmark('a', '2026-12-22T10:05:00Z'))).toBe(false);
  });
});

describe('checking a plan against the expectation', () => {
  const index = 'qlens_orders_customer_id_idx';

  it('finds the index by name, and steps that should have gone', () => {
    const after = plan([
      { operation: 'Bitmap Heap Scan', relation: 'orders' },
      { operation: 'Bitmap Index Scan', index },
    ]);
    expect(checkPlan(after, index, [], [{ operation: 'Seq Scan', relation: 'orders' }])).toEqual({ usesIndex: true, remaining: [], missing: [] });
    const unchanged = plan([{ operation: 'Seq Scan', relation: 'orders' }]);
    expect(checkPlan(unchanged, index, [], [{ operation: 'Seq Scan', relation: 'orders' }])).toMatchObject({
      usesIndex: false,
      remaining: [{ operation: 'Seq Scan' }],
    });
    // A scan of another table is not the one expected to go.
    expect(checkPlan(plan([{ operation: 'Seq Scan', relation: 'products' }]), index, [], [{ operation: 'Seq Scan', relation: 'orders' }])?.remaining).toEqual(
      [],
    );
    expect(checkPlan(null, index, [], [])).toBeNull();
  });

  it('treats a parallel scan as the scan it parallelizes', () => {
    const large = plan([{ operation: 'Gather' }, { operation: 'Parallel Seq Scan', relation: 'orders' }]);
    expect(checkPlan(large, index, [{ operation: 'Seq Scan', relation: 'orders' }], [{ operation: 'Seq Scan', relation: 'orders' }])).toMatchObject({
      missing: [],
      remaining: [{ operation: 'Seq Scan' }],
    });
  });

  it('reports expected baseline steps that are missing', () => {
    const baseline = plan([{ operation: 'Index Scan', relation: 'orders', index: 'other_idx' }]);
    expect(checkPlan(baseline, index, [{ operation: 'Seq Scan', relation: 'orders' }], [])?.missing).toEqual([{ operation: 'Seq Scan', relation: 'orders' }]);
  });

  it('classifies what happened from the plan and the measured verdict, never assuming', () => {
    const used = { usesIndex: true, remaining: [], missing: [] };
    expect(classify(used, comparison('faster'))).toBe('as-expected');
    expect(classify(used, comparison('no clear difference'))).toBe('plan-changed-not-faster');
    expect(classify(used, comparison('below resolution'))).toBe('plan-changed-not-faster');
    expect(classify({ ...used, remaining: [{ operation: 'SORT' }] }, comparison('faster'))).toBe('partial-plan-change');
    expect(classify({ ...used, usesIndex: false }, comparison('faster'))).toBe('plan-unchanged');
    expect(classify(null, comparison('faster'))).toBeNull();
  });
});

describe('results across dataset sizes', () => {
  it('pairs each size with its own before and after, in size order', () => {
    const rows = sizeRows('pg-sizes', [
      benchmark('lab:pg-sizes:medium:after', '2026-12-22T11:05:00Z', 'done', 0.2, 100_000),
      benchmark('lab:pg-sizes:medium:before', '2026-12-22T11:00:00Z', 'done', 9, 100_000),
      benchmark('lab:pg-sizes:small:before', '2026-12-22T10:00:00Z', 'done', 1),
      benchmark('lab:pg-sizes:small:after', '2026-12-22T09:00:00Z', 'done', 0.1),
    ]);
    expect(rows).toEqual([
      // The small after benchmark is older than its baseline, so it does not count.
      { size: 'small', orders: 10_000, without: 1, with: null },
      { size: 'medium', orders: 100_000, without: 9, with: 0.2 },
    ]);
  });
});

describe('the interview script', () => {
  it('fills five minutes without gaps, ending on reset', () => {
    for (const experiment of EXPERIMENTS.filter(({ acrossSizes }) => !acrossSizes)) {
      const stages = interviewStages(experiment, 10_000);
      expect(stages[0]?.start).toBe(0);
      expect(stages.at(-1)?.end).toBe(300);
      stages.slice(1).forEach((stage, position) => expect(stage.start).toBe(stages[position]?.end));
      expect(stages.at(-1)?.step).toBe('reset');
      expect(stages.flatMap(({ points }) => points).join(' ')).toContain('qlens_');
    }
  });
});
