import type { ExecutionPlan, PlanDiagnostic, PostgresPlanNode } from '../types/plan.js';
import { formatCount, ratioBetween } from './plan-values.js';

type PostgresPlan = Extract<ExecutionPlan, { engine: 'postgres' }>;

/**
 * Signals worth a look, not verdicts. Each one has a threshold so that small, harmless cases
 * stay quiet, and each message says when the signal does not matter.
 */
export function diagnosePostgresPlan(plan: PostgresPlan): PlanDiagnostic[] {
  if (plan.mode === 'estimated') return [];

  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const found: PlanDiagnostic[] = [];
  const add = (node: PostgresPlanNode | null, rest: Omit<PlanDiagnostic, 'nodeId'>) =>
    found.push({ nodeId: node?.id ?? null, ...rest });

  for (const node of plan.nodes) {
    const actual = node.actual;
    if (!actual || actual.loops === 0) continue;
    const children = node.childIds.map((id) => byId.get(id) as PostgresPlanNode);

    selectiveSequentialScan(node, add);
    if (!stopsEarly(node, byId)) rowEstimate(node, children, add);
    repeated(node, plan.summary.executionTimeMs, add);
    spills(node, children, add);
    heapFetches(node, add);

    const launched = numberFact(node, 'Workers Launched');
    const planned = numberFact(node, 'Workers Planned');
    if (planned !== null && launched !== null && launched < planned) {
      add(node, {
        code: 'PG_WORKERS_NOT_LAUNCHED',
        severity: 'info',
        title: `${launched} of ${planned} parallel workers started`,
        detail: 'PostgreSQL had fewer worker processes free than it planned for, so this part ran with less parallelism.',
      });
    }
  }

  hotspot(plan, add);
  coldCache(plan, add);
  return found;
}

type Add = (node: PostgresPlanNode | null, diagnostic: Omit<PlanDiagnostic, 'nodeId'>) => void;

function selectiveSequentialScan(node: PostgresPlanNode, add: Add): void {
  if (!node.operation.endsWith('Seq Scan')) return;
  const removed = node.rowsRemoved.find(({ label }) => label === 'by Filter')?.total ?? 0;
  const kept = node.actual?.totalRows ?? 0;
  const read = removed + kept;
  if (removed < 1_000 || kept / read > 0.1) return;

  const percent = ((kept / read) * 100).toFixed(kept / read < 0.01 ? 2 : 1);
  add(node, {
    code: 'PG_SELECTIVE_SEQ_SCAN',
    severity: 'warning',
    title: `Read ${formatCount(read)} rows to keep ${formatCount(kept)} (${percent}%)`,
    detail: `The scan reads the whole of ${node.relation ?? 'the table'} and discards rows that fail the filter. If this query runs often, an index on the filtered columns may let PostgreSQL read only the matching rows. On a small table a scan can still be the fastest choice.`,
  });
}

/** Nodes that pass on the rows of their input, so an estimate error there began below. */
const PASS_THROUGH = /^(Gather|Gather Merge|Limit|Result|Materialize|Sort|Incremental Sort|Unique|Memoize)$/;

function isMisestimated(node: PostgresPlanNode): boolean {
  const actual = node.actual;
  if (!actual || actual.loops === 0) return false;
  const expected = node.estimate.rows;
  const got = actual.rowsPerLoop;
  // Both conditions: 3 rows instead of 40 is a large ratio but cannot matter.
  return ratioBetween(expected, got) >= 10 && Math.abs(expected - got) * actual.loops >= 100;
}

function rowEstimate(node: PostgresPlanNode, children: PostgresPlanNode[], add: Add): void {
  if (!isMisestimated(node)) return;
  if (PASS_THROUGH.test(node.operation) && children.some(isMisestimated)) return;
  const actual = node.actual as NonNullable<PostgresPlanNode['actual']>;
  const expected = node.estimate.rows;
  const got = actual.rowsPerLoop;
  const ratio = ratioBetween(expected, got);

  const direction = got > expected ? 'more' : 'fewer';
  add(node, {
    code: 'PG_ROW_ESTIMATE',
    severity: 'warning',
    title: `${Math.round(ratio)}x ${direction} rows than estimated`,
    detail: `PostgreSQL expected ${formatCount(expected)} rows per loop and got ${formatCount(got)}. It chooses join methods and orders from these estimates, so a large error can lead to a poor plan. ANALYZE refreshes the statistics. Conditions on related columns, which the planner treats as independent, are a common cause and may need CREATE STATISTICS.`,
  });
}

function repeated(node: PostgresPlanNode, executionTimeMs: number | null, add: Add): void {
  const actual = node.actual as NonNullable<PostgresPlanNode['actual']>;
  // Below a Gather, loops count the worker processes, which is parallelism, not repetition.
  const repeats = actual.loops / (actual.parallelProcesses ?? 1);
  if (repeats < 2) return;
  const share = executionTimeMs ? actual.inclusiveTimeMs / executionTimeMs : 0;

  if (node.operation.endsWith('Seq Scan')) {
    add(node, {
      code: 'PG_REPEATED_SCAN',
      severity: 'warning',
      title: `Sequential scan repeated ${formatCount(repeats)} times`,
      detail: `${node.relation ?? 'The table'} is read in full once for every row of an outer input${node.role ? ` (${node.role})` : ''}. An index for the inner condition, or rewriting a correlated subquery as a join, usually avoids this.`,
    });
  } else if (repeats >= 1_000 && share >= 0.25) {
    add(node, {
      code: 'PG_REPEATED_OPERATION',
      severity: 'warning',
      title: `Ran ${formatCount(repeats)} times, ${Math.round(share * 100)}% of the time`,
      detail: 'Each execution is cheap, but there are many of them. A different join method may do the same work in one pass, which PostgreSQL would pick if it expected this many loops.',
    });
  }
}

function spills(node: PostgresPlanNode, children: PostgresPlanNode[], add: Add): void {
  const sortSpace = factOf(node, 'Sort Space Type');
  if (sortSpace === 'Disk') {
    add(node, {
      code: 'PG_SORT_ON_DISK',
      severity: 'warning',
      title: `Sort used disk (${factOf(node, 'Sort Method') ?? 'external'})`,
      detail: `The rows did not fit in work_mem (${factOf(node, 'Sort Space Used') ?? 'size unknown'} were written), so they were sorted in temporary files. A larger work_mem for this query, fewer columns, or an index that already provides the order avoid it.`,
    });
  }
  const batches = numberFact(node, 'Hash Batches');
  if (batches !== null && batches > 1) {
    add(node, {
      code: 'PG_HASH_BATCHES',
      severity: 'warning',
      title: `Hash table split into ${batches} batches`,
      detail: 'The hash table did not fit in work_mem, so both inputs were partly written to temporary files and read again. Usually the planner underestimated the rows, or work_mem is small.',
    });
  }

  // Temporary blocks include the children, so report only those this node wrote itself, and
  // not when a spill above already explains them.
  const own = (node.buffers?.tempWritten ?? 0) - children.reduce((sum, child) => sum + (child.buffers?.tempWritten ?? 0), 0);
  const explained = sortSpace === 'Disk' || [node, ...children].some((item) => (numberFact(item, 'Hash Batches') ?? 1) > 1);
  if (own > 0 && !explained) {
    add(node, {
      code: 'PG_TEMP_FILES',
      severity: 'warning',
      title: `Wrote ${formatCount(own)} temporary blocks`,
      detail: `About ${formatCount((own * 8) / 1024)} MB went to temporary files because the work did not fit in work_mem.`,
    });
  }
}

function heapFetches(node: PostgresPlanNode, add: Add): void {
  const fetches = numberFact(node, 'Heap Fetches');
  const rows = node.actual?.totalRows ?? 0;
  if (!node.operation.endsWith('Index Only Scan') || fetches === null || fetches < 100 || fetches < rows * 0.1) return;
  add(node, {
    code: 'PG_HEAP_FETCHES',
    severity: 'info',
    title: `Index-only scan visited the table ${formatCount(fetches)} times`,
    detail: 'An index-only scan can skip the table only for pages that VACUUM has marked as all-visible. Recently changed pages must be checked in the table. VACUUM updates the marks.',
  });
}

function hotspot(plan: PostgresPlan, add: Add): void {
  const executionTimeMs = plan.summary.executionTimeMs;
  if (!executionTimeMs || executionTimeMs < 1) return;
  const [top] = plan.nodes
    .filter((node) => node.actual?.selfShare !== null && node.actual?.selfShare !== undefined)
    .sort((a, b) => (b.actual?.selfTimeMs ?? 0) - (a.actual?.selfTimeMs ?? 0));
  const share = top?.actual?.selfShare ?? 0;
  if (!top || share < 0.5) return;
  add(top, {
    code: 'PG_HOTSPOT',
    severity: 'info',
    title: `${Math.round(share * 100)}% of the execution time is spent here`,
    detail: 'Measured as this node\'s own time, without its children. It is where a change would help most, but it may be doing necessary work.',
  });
}

function coldCache(plan: PostgresPlan, add: Add): void {
  const read = plan.summary.buffers?.sharedRead ?? 0;
  if (read === 0) return;
  add(null, {
    code: 'PG_BLOCKS_READ',
    severity: 'info',
    title: `${formatCount(read)} blocks were not in PostgreSQL's cache`,
    detail: 'They came from the operating system\'s cache or from disk. A second run usually finds them in the cache and is faster, so compare repeated runs.',
  });
}

/**
 * True when a node did not run to completion because a node above it stopped asking for rows,
 * as under LIMIT or on the inner side of EXISTS. Its actual rows are then fewer than the
 * planner's estimate for a full run, without the estimate being wrong.
 */
function stopsEarly(node: PostgresPlanNode, byId: Map<string, PostgresPlanNode>): boolean {
  let child = node;
  let parent = node.parentId ? byId.get(node.parentId) : undefined;
  while (parent) {
    if (parent.operation.includes('Limit')) return true;
    const join = factOf(parent, 'Join Type');
    if ((join === 'Semi' || join === 'Anti') && parent.childIds[1] === child.id) return true;
    if (child.role?.startsWith('SubPlan') && parent.childIds.includes(child.id)) return false;
    if (/^(Parallel )?(Sort|Hash|Materialize|HashAggregate|Aggregate)$/.test(parent.operation)) return false;
    child = parent;
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  return false;
}

function factOf(node: PostgresPlanNode, label: string): string | null {
  return node.facts.find((fact) => fact.label === label)?.value ?? null;
}

function numberFact(node: PostgresPlanNode, label: string): number | null {
  const value = Number(factOf(node, label));
  return factOf(node, label) === null || !Number.isFinite(value) ? null : value;
}
