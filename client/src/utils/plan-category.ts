import type { PlanNode } from '../types/plan';

/**
 * What kind of work a plan step does. Only data access gets a colour of its own: a full
 * scan, an index, or a join of two inputs. The rest are told apart by their label and icon.
 */
export type PlanCategory = 'scan' | 'index' | 'join' | 'sort' | 'aggregate' | 'other';

export const CATEGORY_NAMES: Record<PlanCategory, string> = {
  scan: 'Full scan',
  index: 'Index access',
  join: 'Join',
  sort: 'Sort',
  aggregate: 'Aggregation',
  other: 'Other',
};

const POSTGRES: [RegExp, PlanCategory][] = [
  [/^(Parallel )?(Index|Index Only|Bitmap Index|Bitmap Heap) Scan/, 'index'],
  [/^(Parallel )?(Seq Scan|Tid Scan|Tid Range Scan|Sample Scan)/, 'scan'],
  [/^(Nested Loop|Hash Join|Merge Join|Hash$)/, 'join'],
  [/^(Incremental )?Sort$/, 'sort'],
  [/^(Aggregate|HashAggregate|GroupAggregate|MixedAggregate|Partial .*Aggregate|Finalize .*Aggregate|WindowAgg|Group|Unique)/, 'aggregate'],
];

const MONGODB: [RegExp, PlanCategory][] = [
  [/^COLLSCAN$|^\$cursor$/, 'scan'],
  [/^(IXSCAN|EXPRESS_IXSCAN|IDHACK|COUNT_SCAN|DISTINCT_SCAN|FETCH|SORT_MERGE|EXPRESS_.*)$/, 'index'],
  [/^(\$lookup|EQ_LOOKUP|\$graphLookup|HASH_JOIN|NESTED_LOOP_JOIN.*)$/, 'join'],
  [/^(SORT|SORT_KEY_GENERATOR|\$sort)$/, 'sort'],
  [/^(GROUP|\$group|\$bucket.*|\$count|COUNT|\$sortByCount|\$facet)$/, 'aggregate'],
];

export function planCategory(node: Pick<PlanNode, 'engine' | 'operation'>): PlanCategory {
  const rules = node.engine === 'postgres' ? POSTGRES : MONGODB;
  return rules.find(([pattern]) => pattern.test(node.operation))?.[1] ?? 'other';
}

/** The colour of a category's marker. Categories without one use the faint line colour. */
export const CATEGORY_COLOURS: Record<PlanCategory, string> = {
  scan: 'var(--color-series-2)',
  index: 'var(--color-series-3)',
  join: 'var(--color-series-1)',
  sort: 'var(--color-line-strong)',
  aggregate: 'var(--color-line-strong)',
  other: 'var(--color-line-strong)',
};
