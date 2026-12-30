import { describe, expect, it } from 'vitest';
import { parseMongoPlan } from '../../src/plans/mongodb-plan-parser.js';
import type { MongoPlanNode } from '../../src/types/plan.js';
import { loadPlanFixture, loadPlanFixtures } from '../helpers/plan-fixtures.js';

// These fixtures are constructed from MongoDB's documented explain format, not captured.
// The integration tests read real explain output from the MongoDB container.
const parse = (name: string) => {
  const fixture = loadPlanFixture('mongodb', name);
  return parseMongoPlan(fixture.plan, fixture.mode);
};
const operations = (name: string) => parse(name).nodes.map(({ id, operation }) => `${id} ${operation}`);
const codes = (name: string) => parse(name).diagnostics.map(({ code, nodeId }) => `${code} ${nodeId ?? 'plan'}`);
const node = (name: string, id: string) => parse(name).nodes.find((item) => item.id === id) as MongoPlanNode;

describe.each(loadPlanFixtures('mongodb'))('every plan: $name', ({ plan: raw, mode }) => {
  const plan = parseMongoPlan(raw, mode);

  it('forms one tree and keeps the raw output', () => {
    expect(plan.raw).toBe(raw);
    expect(plan.nodes[0]?.parentId).toBeNull();
    for (const current of plan.nodes) {
      for (const childId of current.childIds) expect(plan.nodes.find(({ id }) => id === childId)?.parentId).toBe(current.id);
      expect(current.raw).not.toHaveProperty('inputStage');
      expect(current.raw).not.toHaveProperty('inputStages');
    }
  });

  it('has statistics only when the query ran', () => {
    expect(plan.nodes.some(({ stats }) => stats !== null)).toBe(mode === 'actual');
  });
});

describe('reading MongoDB plans', () => {
  it('reads a classic tree with its statistics', () => {
    expect(operations('classic-collscan')).toEqual(['1 PROJECTION_DEFAULT', '1.1 COLLSCAN']);
    expect(node('classic-collscan', '1.1')).toMatchObject({
      relation: 'orders',
      stats: { nReturned: 30, docsExamined: 10_000, executionTimeMillisEstimate: 5 },
    });
    expect(parse('classic-collscan').summary).toMatchObject({ queryEngine: 'classic', totalDocsExamined: 10_000, nReturned: 30 });
  });

  it('follows several children', () => {
    expect(operations('classic-or-ratio')).toEqual(['1 SUBPLAN', '1.1 FETCH', '1.1.1 OR', '1.1.1.1 IXSCAN', '1.1.1.2 IXSCAN']);
    expect(node('classic-or-ratio', '1.1.1.2')).toMatchObject({ index: 'totalCents_1', target: 'orders using totalCents_1' });
  });

  it('shows the readable SBE plan, with the low-level stages\' numbers attached', () => {
    const plan = parse('sbe-group-then-sort');
    expect(plan.summary).toMatchObject({ queryEngine: 'sbe', explainVersion: '2', pipelineStages: 1 });
    expect(operations('sbe-group-then-sort')).toEqual(['1 $sort', '1.1 GROUP', '1.1.1 COLLSCAN']);
    // The outermost stage of planNodeId 1 is the filter, which kept 9,043 of 10,000.
    const scan = node('sbe-group-then-sort', '1.1.1');
    expect(scan.stats?.nReturned).toBe(9_043);
    expect(scan.stats?.other).toContainEqual({ label: 'scan numReads', value: '10,000' });
    expect(node('sbe-group-then-sort', '1')).toMatchObject({ layer: 'pipeline', stats: { nReturned: 22 } });
  });

  it('puts pipeline stages above the query layer that feeds them', () => {
    expect(operations('pipeline-lookup-scans')).toEqual(['1 $lookup', '1.1 COLLSCAN']);
    expect(node('pipeline-lookup-scans', '1')).toMatchObject({ relation: 'payments_archive', stats: { docsExamined: 30_000 } });
  });

  it('separates plan facts from measured statistics', () => {
    const sort = node('classic-blocking-sort', '1.1');
    expect(sort.facts.map(({ label }) => label)).toEqual(['sortPattern', 'memLimit', 'limitAmount', 'type']);
    expect(sort.stats?.other).toContainEqual({ label: 'usedDisk', value: 'false' });
  });

  it('reads 64-bit numbers in Extended JSON and survives missing fields', () => {
    const plan = parse('partial-fields');
    expect(plan.summary).toMatchObject({ namespace: null, nReturned: 4_416, executionTimeMs: null });
    expect(node('partial-fields', '1.1').stats?.keysExamined).toBe(4_416);
  });
});

describe('MongoDB diagnostics', () => {
  it.each([
    ['classic-collscan', ['MONGO_SELECTIVE_COLLSCAN 1.1']],
    ['classic-blocking-sort', ['MONGO_BLOCKING_SORT 1.1', 'MONGO_REJECTED_PLANS plan']],
    ['classic-estimated', ['MONGO_COLLSCAN 1.1']],
    ['classic-or-ratio', ['MONGO_EXAMINED_RATIO plan']],
    ['pipeline-lookup-scans', ['MONGO_SELECTIVE_COLLSCAN 1.1', 'MONGO_LOOKUP_COLLSCAN 1']],
    // A $group returns one document per group, so few out for many in is expected.
    ['sbe-group-then-sort', ['MONGO_BLOCKING_SORT 1']],
    ['eof-missing-collection', []],
  ])('%s', (name, expected) => {
    expect(codes(name).sort()).toEqual([...expected].sort());
  });
});
