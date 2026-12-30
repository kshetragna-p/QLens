import { describe, expect, it } from 'vitest';
import { planCategory } from '../src/utils/plan-category';

describe('plan step categories', () => {
  it.each([
    ['Seq Scan', 'scan'],
    ['Parallel Seq Scan', 'scan'],
    ['Index Scan', 'index'],
    ['Index Scan Backward', 'index'],
    ['Index Only Scan', 'index'],
    ['Bitmap Heap Scan', 'index'],
    ['Bitmap Index Scan', 'index'],
    ['Hash Join', 'join'],
    ['Hash', 'join'],
    ['Nested Loop', 'join'],
    ['Merge Join', 'join'],
    ['Sort', 'sort'],
    ['Incremental Sort', 'sort'],
    ['HashAggregate', 'aggregate'],
    ['Finalize GroupAggregate', 'aggregate'],
    ['Aggregate', 'aggregate'],
    ['Limit', 'other'],
    ['Gather Merge', 'other'],
  ] as const)('PostgreSQL %s is %s', (operation, category) => {
    expect(planCategory({ engine: 'postgres', operation })).toBe(category);
  });

  it.each([
    ['COLLSCAN', 'scan'],
    ['IXSCAN', 'index'],
    ['FETCH', 'index'],
    ['EXPRESS_IXSCAN', 'index'],
    ['$lookup', 'join'],
    ['EQ_LOOKUP', 'join'],
    ['SORT', 'sort'],
    ['$sort', 'sort'],
    ['GROUP', 'aggregate'],
    ['$group', 'aggregate'],
    ['LIMIT', 'other'],
    ['PROJECTION_SIMPLE', 'other'],
  ] as const)('MongoDB %s is %s', (operation, category) => {
    expect(planCategory({ engine: 'mongodb', operation })).toBe(category);
  });
});
