import { describe, expect, it } from 'vitest';
import type { MongoPlanNode, PostgresPlanNode } from '../src/types/plan';
import { edgeWidth, formatPlanTime, formatShare, headlineMetrics } from '../src/utils/plan-format';

const base = {
  parentId: null,
  childIds: [],
  target: null,
  relation: null,
  index: null,
  role: null,
  facts: [],
  diagnostics: [],
  raw: {},
};
const estimate = { startupCost: 0, totalCost: 214, rows: 30, width: 25 };

const pg = (actual: PostgresPlanNode['actual']): PostgresPlanNode => ({
  ...base,
  id: '1',
  operation: 'Seq Scan',
  engine: 'postgres',
  estimate,
  actual,
  rowsRemoved: [],
  buffers: null,
});

describe('plan formatting', () => {
  it('keeps the digits that sub-millisecond plan times need', () => {
    expect(formatPlanTime(0.013)).toBe('0.013 ms');
    expect(formatPlanTime(29.4639)).toBe('29.46 ms');
    expect(formatPlanTime(1234.5)).toBe('1,235 ms');
    expect(formatShare(0.004)).toBe('under 1%');
  });

  it('calls a cost a cost, not a time, in an estimated plan', () => {
    expect(headlineMetrics(pg(null))).toEqual(['Cost 0.00 to 214.00', '30 rows estimated']);
  });

  it('compares actual rows with the estimate for the same number of loops', () => {
    const actual = {
      loops: 50,
      parallelProcesses: null,
      startupTimeMs: 0,
      totalTimeMsPerLoop: 0.3,
      rowsPerLoop: 38,
      totalRows: 1_900,
      inclusiveTimeMs: 15,
      selfTimeMs: 15,
      selfShare: 0.9,
      timingExact: true,
      timingNote: null,
    };
    expect(headlineMetrics(pg(actual))).toEqual([
      '15.00 ms own, 15.00 ms total',
      '1,900 rows over 50 loops, est. 1,500',
    ]);
    expect(headlineMetrics(pg({ ...actual, loops: 0 }))).toEqual(['Never executed']);
  });

  it('shows what a MongoDB stage examined', () => {
    const node: MongoPlanNode = {
      ...base,
      id: '1',
      operation: 'COLLSCAN',
      engine: 'mongodb',
      layer: 'query',
      stats: { nReturned: 30, executionTimeMillisEstimate: 5, docsExamined: 10_000, keysExamined: 0, other: [] },
    };
    expect(headlineMetrics(node)).toEqual(['30 documents returned', 'Examined 10,000 docs']);
  });

  it('draws busier edges thicker, within limits', () => {
    expect(edgeWidth(0)).toBeLessThan(edgeWidth(1_000));
    expect(edgeWidth(10 ** 12)).toBe(8);
  });
});
