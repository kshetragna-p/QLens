import { describe, expect, it } from 'vitest';
import { operationName, parsePostgresPlan } from '../../src/plans/postgres-plan-parser.js';
import type { PostgresPlanNode } from '../../src/types/plan.js';
import { loadPlanFixture, loadPlanFixtures } from '../helpers/plan-fixtures.js';

// The fixtures are real EXPLAIN output from PostgreSQL 16 on the demo dataset. See their
// files for the query, settings and dataset size of each.
const parse = (name: string) => {
  const fixture = loadPlanFixture('postgres', name);
  return parsePostgresPlan(fixture.plan, fixture.mode);
};
const node = (name: string, id: string) => parse(name).nodes.find((item) => item.id === id) as PostgresPlanNode;
const codes = (name: string) => parse(name).diagnostics.map(({ code, nodeId }) => `${code} ${nodeId ?? 'plan'}`);

describe.each(loadPlanFixtures('postgres'))('every real plan: $name', ({ plan: raw, mode }) => {
  const plan = parsePostgresPlan(raw, mode);

  it('forms one tree whose links agree in both directions', () => {
    const ids = new Set(plan.nodes.map(({ id }) => id));
    expect(plan.nodes[0]?.parentId).toBeNull();
    for (const current of plan.nodes) {
      for (const childId of current.childIds) expect(plan.nodes.find(({ id }) => id === childId)?.parentId).toBe(current.id);
      if (current.parentId) expect(ids.has(current.parentId)).toBe(true);
    }
  });

  it('keeps the raw output, and each node without its children', () => {
    expect(plan.raw).toBe(raw);
    for (const current of plan.nodes) expect(current.raw).not.toHaveProperty('Plans');
  });

});

const byMode = (mode: string) => loadPlanFixtures('postgres').filter((fixture) => fixture.mode === mode);

describe.each(byMode('actual'))('every real actual plan: $name', ({ plan: raw, mode }) => {
  const plan = parsePostgresPlan(raw, mode);

  it('splits time so that own times add up to the root, not more', () => {
    const root = plan.nodes[0]?.actual;
    const selfTotal = plan.nodes.reduce((sum, item) => sum + (item.actual?.selfTimeMs ?? 0), 0);
    const exact = plan.nodes.every((item) => item.actual?.timingExact !== false);
    for (const item of plan.nodes) expect(item.actual?.selfTimeMs).toBeGreaterThanOrEqual(0);
    if (exact) expect(selfTotal).toBeCloseTo(root?.inclusiveTimeMs ?? 0, 6);
    // Adding the inclusive times would be the classic mistake, and gives far more.
    const naive = plan.nodes.reduce((sum, item) => sum + (item.actual?.inclusiveTimeMs ?? 0), 0);
    if (plan.nodes.length > 2) expect(naive).toBeGreaterThan(selfTotal);
    expect(root?.inclusiveTimeMs).toBeLessThanOrEqual(plan.summary.executionTimeMs ?? 0);
  });

});

describe.each(byMode('estimated'))('every real estimated plan: $name', ({ plan: raw, mode }) => {
  const plan = parsePostgresPlan(raw, mode);

  it('has estimates and nothing measured', () => {
    expect(plan.summary.executionTimeMs).toBeNull();
    expect(plan.nodes.every((item) => item.actual === null && item.estimate.totalCost > 0)).toBe(true);
    expect(plan.diagnostics).toEqual([]);
  });
});

describe('reading PostgreSQL plans', () => {
  it('keeps costs, which are not milliseconds, apart from times', () => {
    const scan = node('seq-scan-selective', '1');
    expect(scan.estimate).toEqual({ startupCost: 0, totalCost: 214, rows: 30, width: 25 });
    expect(scan.actual).toMatchObject({ loops: 1, rowsPerLoop: 30, totalRows: 30 });
    expect(scan.actual?.totalTimeMsPerLoop).toBeLessThan(5);
  });

  it('multiplies per-loop averages by the loops', () => {
    // Scans orders once for each of 50 customers: 0.297 ms and 38 rows per loop.
    const inner = node('subplan-repeated', '1.1.1.1');
    expect(inner.actual).toMatchObject({ loops: 50, rowsPerLoop: 38, totalRows: 1_900 });
    expect(inner.actual?.inclusiveTimeMs).toBeCloseTo(0.297 * 50, 6);
    expect(inner.rowsRemoved).toEqual([{ label: 'by Filter', perLoop: 9_962, total: 498_100 }]);
    // The parent's 15.018 ms already contain those 14.85 ms.
    expect(node('subplan-repeated', '1.1').actual?.selfTimeMs).toBeCloseTo(15.018 - 0.299 * 50, 6);
  });

  it('treats loops below a Gather as processes running at the same time', () => {
    const scan = node('parallel-aggregate', '1.1.1.1.1');
    expect(scan.operation).toBe('Parallel Seq Scan');
    expect(scan.actual).toMatchObject({ loops: 3, parallelProcesses: 3, totalRows: 500_001, timingExact: false });
    // Not 3 x 13.119: the three processes ran at once.
    expect(scan.actual?.inclusiveTimeMs).toBeCloseTo(13.119, 6);
    expect(node('parallel-aggregate', '1.1').actual).toMatchObject({ parallelProcesses: null, timingExact: true });
  });

  it('marks a node that never ran', () => {
    expect(node('never-executed', '1.2').actual).toMatchObject({ loops: 0, totalRows: 0, selfTimeMs: 0 });
  });

  it('does not subtract a CTE from its parent twice', () => {
    expect(node('cte-materialized', '1.1').role).toBe('CTE big');
    expect(node('cte-materialized', '1').actual?.selfTimeMs).toBeCloseTo(0.572 - 0.506 - 0.062, 6);
    expect(node('cte-materialized', '1.2.1').actual?.timingExact).toBe(false);
  });

  it('names roles, targets, facts and buffers', () => {
    expect(node('initplan', '1.1')).toMatchObject({ operation: 'Aggregate', role: 'InitPlan 1 (returns $0)' });
    expect(node('index-scan', '1.1')).toMatchObject({ operation: 'Bitmap Index Scan', target: 'fixture_customer_idx' });
    expect(node('nested-loop-index', '1.2').target).toBe('orders o using orders_pkey');
    expect(node('sort-disk', '1').facts).toEqual(
      expect.arrayContaining([{ label: 'Sort Method', value: 'external merge' }, { label: 'Sort Space Type', value: 'Disk' }]),
    );
    expect(node('hash-batches', '1').buffers?.tempWritten).toBe(23);
    expect(parse('sort-disk').summary.settings).toEqual([{ label: 'work_mem', value: '64kB' }]);
  });

  it.each([
    [{ 'Node Type': 'Aggregate', Strategy: 'Hashed' }, 'HashAggregate'],
    [{ 'Node Type': 'Aggregate', Strategy: 'Sorted', 'Partial Mode': 'Finalize' }, 'Finalize GroupAggregate'],
    [{ 'Node Type': 'Hash Join', 'Join Type': 'Right Anti' }, 'Hash Right Anti Join'],
    [{ 'Node Type': 'Nested Loop', 'Join Type': 'Left' }, 'Nested Loop Left Join'],
    [{ 'Node Type': 'Index Scan', 'Scan Direction': 'Backward' }, 'Index Scan Backward'],
    [{ 'Node Type': 'Seq Scan', 'Parallel Aware': true }, 'Parallel Seq Scan'],
  ])('names %j as PostgreSQL text output does', (raw, name) => {
    expect(operationName(raw)).toBe(name);
  });
});

describe('PostgreSQL diagnostics on real plans', () => {
  it.each([
    ['seq-scan-selective', ['PG_SELECTIVE_SEQ_SCAN 1']],
    ['index-scan', ['PG_BLOCKS_READ plan']],
    ['subplan-repeated', ['PG_SELECTIVE_SEQ_SCAN 1.1.1.1', 'PG_REPEATED_SCAN 1.1.1.1', 'PG_HOTSPOT 1.1.1.1']],
    ['sort-disk', ['PG_SORT_ON_DISK 1', 'PG_HOTSPOT 1']],
    ['hash-batches', ['PG_HASH_BATCHES 1.2', 'PG_HOTSPOT 1']],
    ['initplan', ['PG_SELECTIVE_SEQ_SCAN 1', 'PG_ROW_ESTIMATE 1', 'PG_HOTSPOT 1']],
    ['never-executed', []],
    ['estimated-join', []],
  ])('%s', (name, expected) => {
    expect(codes(name)).toEqual(expected);
  });

  it('reports an estimate error once, where it starts, and not on the Gather above it', () => {
    expect(codes('misestimate').filter((code) => code.startsWith('PG_ROW_ESTIMATE'))).toEqual(['PG_ROW_ESTIMATE 1.1']);
    expect(parse('misestimate').diagnostics.find(({ code }) => code === 'PG_ROW_ESTIMATE')?.title).toBe('580x fewer rows than estimated');
  });

  it('does not call parallel worker processes repeated scans', () => {
    expect(codes('parallel-aggregate').some((code) => code.startsWith('PG_REPEATED'))).toBe(false);
  });

  it('does not report rows cut short by LIMIT as an estimate error', () => {
    // The Sort was estimated at 10,000 rows and returned 20, because LIMIT stopped reading.
    expect(node('sort-top-n', '1.1').estimate.rows).toBe(10_000);
    expect(codes('sort-top-n')).not.toContain('PG_ROW_ESTIMATE 1.1');
    expect(codes('subplan-repeated')).not.toContain('PG_ROW_ESTIMATE 1.1');
  });

  it('gives no signal for an estimated plan', () => {
    expect(parse('estimated-join').diagnostics).toEqual([]);
  });

  it('attaches each diagnostic to its node', () => {
    const plan = parse('subplan-repeated');
    expect(plan.nodes.find(({ id }) => id === '1.1.1.1')?.diagnostics).toHaveLength(3);
  });
});
