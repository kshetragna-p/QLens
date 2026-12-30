import type {
  ExecutionPlan,
  PlanMode,
  PostgresActual,
  PostgresBuffers,
  PostgresPlanNode,
} from '../types/plan.js';
import { diagnosePostgresPlan } from './postgres-diagnostics.js';
import { describe, isObject, numberOf, textOf, type JsonObject } from './plan-values.js';

type PostgresPlan = Extract<ExecutionPlan, { engine: 'postgres' }>;

/** Fields shown as facts, in this order, when present. */
const FACT_FIELDS = [
  'Index Cond', 'Recheck Cond', 'Filter', 'Join Filter', 'Hash Cond', 'Merge Cond', 'Order By',
  'Sort Key', 'Presorted Key', 'Sort Method', 'Sort Space Used', 'Sort Space Type', 'Group Key',
  'Hash Buckets', 'Original Hash Buckets', 'Hash Batches', 'Original Hash Batches', 'Peak Memory Usage',
  'Heap Fetches', 'Exact Heap Blocks', 'Lossy Heap Blocks', 'Workers Planned', 'Workers Launched',
  'Cache Key', 'Cache Hits', 'Cache Misses', 'Cache Evictions', 'Cache Overflows', 'Scan Direction',
  'Partial Mode', 'Strategy', 'Join Type', 'Inner Unique', 'Single Copy', 'CTE Name', 'Function Name',
];

const REMOVED_FIELDS = ['Rows Removed by Filter', 'Rows Removed by Join Filter', 'Rows Removed by Index Recheck'];


interface Context {
  /** Below a Gather: times are averages over worker processes that ran at the same time. */
  processes: number | null;
}

/**
 * Turns the output of EXPLAIN (FORMAT JSON) into the shared plan model.
 *
 * Three rules from PostgreSQL's reporting decide how times are read:
 *   1. Actual rows and times are averages for one loop. A node inside a nested loop can run
 *      thousands of times, so totals are the average multiplied by the loops.
 *   2. A node's time includes its children. Adding the times of a parent and its children
 *      would count the children twice, so each node's own time is what is left after
 *      subtracting its children.
 *   3. Below a Gather, several processes run the same node at once and the time is their
 *      average. Multiplying by loops there would count parallel time as if it were in series.
 */
export function parsePostgresPlan(raw: unknown, mode: PlanMode): PostgresPlan {
  const top = (Array.isArray(raw) ? raw[0] : raw) as unknown;
  if (!isObject(top) || !isObject(top.Plan)) throw new Error('The output has no "Plan"');

  const executionTimeMs = numberOf(top['Execution Time']);
  const nodes: PostgresPlanNode[] = [];
  visit(top.Plan, '1', null, { processes: null }, nodes);
  computeSelfTimes(nodes, executionTimeMs);

  const root = nodes[0] as PostgresPlanNode;
  const plan: PostgresPlan = {
    engine: 'postgres',
    mode,
    rootId: root.id,
    nodes,
    summary: {
      planningTimeMs: numberOf(top['Planning Time']),
      executionTimeMs,
      totalCost: root.estimate.totalCost,
      estimatedRows: root.estimate.rows,
      actualRows: root.actual?.totalRows ?? null,
      buffers: root.buffers,
      settings: Object.entries(isObject(top.Settings) ? top.Settings : {})
        // search_path is set by QLens itself and says nothing about the plan.
        .filter(([name]) => name !== 'search_path')
        .map(([label, value]) => ({ label, value: describe(value) })),
    },
    diagnostics: [],
    raw,
  };
  plan.diagnostics = diagnosePostgresPlan(plan);
  for (const diagnostic of plan.diagnostics) {
    plan.nodes.find(({ id }) => id === diagnostic.nodeId)?.diagnostics.push(diagnostic);
  }
  return plan;
}

function visit(
  node: JsonObject,
  id: string,
  parentId: string | null,
  context: Context,
  nodes: PostgresPlanNode[],
): void {
  const { Plans: children, ...own } = node;
  const operation = operationName(own);
  const relation = textOf(own['Relation Name']) ?? textOf(own['CTE Name']) ?? textOf(own['Function Name']);
  const index = textOf(own['Index Name']);
  const loops = numberOf(own['Actual Loops']);

  const current: PostgresPlanNode = {
    engine: 'postgres',
    id,
    parentId,
    childIds: [],
    operation,
    target: targetOf(own, relation, index),
    relation,
    index,
    role: roleOf(own),
    facts: FACT_FIELDS.filter((field) => own[field] !== undefined).map((field) => ({
      label: field,
      value: describeFact(field, own[field]),
    })),
    diagnostics: [],
    raw: own,
    estimate: {
      startupCost: numberOf(own['Startup Cost']) ?? 0,
      totalCost: numberOf(own['Total Cost']) ?? 0,
      rows: numberOf(own['Plan Rows']) ?? 0,
      width: numberOf(own['Plan Width']) ?? 0,
    },
    actual: loops === null ? null : readActual(own, loops, context),
    rowsRemoved: REMOVED_FIELDS.filter((field) => numberOf(own[field]) !== null).map((field) => {
      const perLoop = numberOf(own[field]) ?? 0;
      return { label: field.replace('Rows Removed by ', 'by '), perLoop, total: perLoop * Math.max(loops ?? 1, 1) };
    }),
    buffers: readBuffers(own),
  };
  nodes.push(current);

  // Worker processes plus the leader, which takes part by default.
  const launched = numberOf(own['Workers Launched']) ?? numberOf(own['Workers Planned']);
  const isGather = own['Node Type'] === 'Gather' || own['Node Type'] === 'Gather Merge';
  const childContext = isGather && launched !== null ? { processes: launched + 1 } : context;

  (Array.isArray(children) ? children : []).filter(isObject).forEach((child, position) => {
    const childId = `${id}.${position + 1}`;
    current.childIds.push(childId);
    visit(child, childId, id, childContext, nodes);
  });
}

function readActual(node: JsonObject, loops: number, context: Context): PostgresActual {
  const perLoop = numberOf(node['Actual Total Time']) ?? 0;
  const rowsPerLoop = numberOf(node['Actual Rows']) ?? 0;
  // All loops together. Below a Gather the loops are shared out between processes that ran
  // at the same time, so divide by their number to approximate elapsed time.
  const inclusiveTimeMs = (perLoop * loops) / (context.processes ?? 1);
  return {
    loops,
    parallelProcesses: context.processes,
    startupTimeMs: numberOf(node['Actual Startup Time']) ?? 0,
    totalTimeMsPerLoop: perLoop,
    rowsPerLoop,
    totalRows: rowsPerLoop * loops,
    inclusiveTimeMs,
    selfTimeMs: inclusiveTimeMs,
    selfShare: null,
    timingExact: context.processes === null,
    timingNote:
      context.processes === null
        ? null
        : `Run by ${context.processes} processes at the same time. Times are averages, so this is an approximation.`,
  };
}

/** A node's own time: its inclusive time minus that of its children. */
function computeSelfTimes(nodes: PostgresPlanNode[], executionTimeMs: number | null): void {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    const actual = node.actual;
    if (!actual) continue;

    const children = node.childIds.map((id) => byId.get(id) as PostgresPlanNode);
    // A materialized CTE is produced while the CTE Scans that read it pull rows, so its time is
    // already inside theirs. Subtracting it from its parent as well would count it twice.
    const counted = children.filter((child) => !child.role?.startsWith('CTE '));
    const childTime = counted.reduce((sum, child) => sum + (child.actual?.inclusiveTimeMs ?? 0), 0);
    const self = actual.inclusiveTimeMs - childTime;

    // Rounding in the reported times can make a tiny negative. More than that means the
    // tree's times do not nest, so the result cannot be trusted.
    actual.selfTimeMs = Math.max(self, 0);
    if (self < -0.01) {
      actual.timingExact = false;
      actual.timingNote ??= 'The children took longer than this node, which happens when they run concurrently or share work. Self time is shown as 0.';
    }
    if (node.operation === 'CTE Scan') {
      actual.timingExact = false;
      actual.timingNote ??= 'Includes producing the CTE rows it read, which also appears under the CTE itself.';
    }
    actual.selfShare = executionTimeMs ? Math.min(actual.selfTimeMs / executionTimeMs, 1) : null;
  }
}

/** The name PostgreSQL's text format would show, for example "Parallel Hash Left Join". */
export function operationName(node: JsonObject): string {
  const type = textOf(node['Node Type']) ?? 'Unknown';
  let name = type;

  if (type === 'Aggregate') {
    name = { Hashed: 'HashAggregate', Sorted: 'GroupAggregate', Mixed: 'MixedAggregate' }[textOf(node.Strategy) ?? ''] ?? 'Aggregate';
  } else if (type === 'SetOp') {
    name = textOf(node.Strategy) === 'Hashed' ? 'HashSetOp' : 'SetOp';
  } else if (['Nested Loop', 'Merge Join', 'Hash Join'].includes(type)) {
    const join = textOf(node['Join Type']) ?? 'Inner';
    if (join !== 'Inner') name = type === 'Nested Loop' ? `${type} ${join} Join` : type.replace(' Join', ` ${join} Join`);
  }
  if (textOf(node['Scan Direction']) === 'Backward') name += ' Backward';
  const partial = textOf(node['Partial Mode']);
  if (partial && partial !== 'Simple') name = `${partial} ${name}`;
  if (node['Parallel Aware'] === true) name = `Parallel ${name}`;
  return name;
}

function targetOf(node: JsonObject, relation: string | null, index: string | null): string | null {
  const alias = textOf(node.Alias);
  const table = relation && alias && alias !== relation ? `${relation} ${alias}` : relation;
  if (index && table) return `${table} using ${index}`;
  return index ?? table;
}

function roleOf(node: JsonObject): string | null {
  const subplan = textOf(node['Subplan Name']);
  if (subplan) return subplan;
  const relationship = textOf(node['Parent Relationship']);
  return relationship && !['Outer', 'Inner', 'Member'].includes(relationship) ? relationship : null;
}

function describeFact(field: string, value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => describe(item)).join(', ');
  if (field === 'Sort Space Used' || field === 'Peak Memory Usage') return `${describe(value)} kB`;
  return describe(value);
}

function readBuffers(node: JsonObject): PostgresBuffers | null {
  if (numberOf(node['Shared Hit Blocks']) === null && numberOf(node['Temp Written Blocks']) === null) return null;
  const read = (field: string) => numberOf(node[field]) ?? 0;
  return {
    sharedHit: read('Shared Hit Blocks'),
    sharedRead: read('Shared Read Blocks'),
    sharedDirtied: read('Shared Dirtied Blocks'),
    sharedWritten: read('Shared Written Blocks'),
    localHit: read('Local Hit Blocks'),
    localRead: read('Local Read Blocks'),
    tempRead: read('Temp Read Blocks'),
    tempWritten: read('Temp Written Blocks'),
  };
}

