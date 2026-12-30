import type { AdvisorNote, Evidence, IndexRecommendation, RecommendedColumn } from '../types/advisor.js';
import type { ExecutionPlan, PostgresPlanNode } from '../types/plan.js';
import type { PostgresTable } from '../types/schema.js';
import { comparablePostgresIndex, findCovering, supersededBy, type ComparableIndex } from './index-coverage.js';
import { indexNameFor, postgresCreateCommand } from './index-spec.js';
import type { ColumnPredicate, QueryShape, TableReference } from './postgres-query-analysis.js';

/**
 * Conservative rules: each recommendation needs evidence in the plan that the database read
 * many rows to use few of them, on a table large enough for that to matter, and no existing
 * index that already serves the same columns. INDEX_ADVISOR.md describes each rule.
 */
export const POSTGRES_LIMITS = {
  /** Below this, reading the whole table is cheap, and an index adds upkeep for little gain. */
  minTableRows: 1_000,
  /** A scan that keeps at most this share of what it reads is selective. */
  selectiveShare: 0.1,
  /** And it must avoid at least this many rows, or the gain is too small to matter. */
  minRowsAvoided: 1_000,
  /** ORDER BY ... LIMIT n gets an index for the order only up to this n. */
  maxTopN: 1_000,
  /** A join's other side may have at most this many rows, so that one index lookup each is cheap. */
  maxJoinLookups: 1_000,
} as const;

type PostgresPlan = Extract<ExecutionPlan, { engine: 'postgres' }>;

export interface AdvisorOutput {
  recommendations: IndexRecommendation[];
  notes: AdvisorNote[];
}

interface Candidate {
  ruleId: string;
  relatedRules: string[];
  reference: TableReference;
  columns: RecommendedColumn[];
  evidence: Evidence[];
  reason: string;
  benefits: string[];
  limitations: string[];
}

interface ScanReading {
  node: PostgresPlanNode;
  /** Rows the scan passed on, over all loops. */
  kept: number;
  /** Rows it looked at, over all loops. */
  read: number;
  share: number;
  loops: number;
  measured: boolean;
}

const SEQUENTIAL = new Set(['Seq Scan', 'Parallel Seq Scan']);
const INDEXED = new Set(['Index Scan', 'Index Only Scan', 'Bitmap Heap Scan', 'Parallel Index Scan', 'Parallel Index Only Scan', 'Parallel Bitmap Heap Scan']);
const PASS_THROUGH = new Set(['Materialize', 'Memoize', 'Hash', 'Gather', 'Gather Merge']);

const count = (value: number) => Math.round(value).toLocaleString('en-US');
const percent = (share: number) => (share < 0.001 ? 'under 0.1%' : `${(share * 100).toFixed(share < 0.01 ? 2 : 1)}%`);
const list = (columns: readonly { name: string }[]) => columns.map(({ name }) => name).join(', ');

export function advisePostgres(shape: QueryShape, plan: PostgresPlan): AdvisorOutput {
  const notes: AdvisorNote[] = [];
  const candidates: Candidate[] = [];
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const note = (ruleId: string, target: string | null, title: string, detail: string, nodeId: string | null = null) => {
    if (!notes.some((item) => item.ruleId === ruleId && item.target === target)) notes.push({ ruleId, target, title, detail, nodeId });
  };

  for (const reference of shape.tables) {
    const { table, alias } = reference;
    const scans = plan.nodes.filter((node) => node.relation === table.name && aliasOf(node) === alias);
    const predicates = uniqueColumns(shape.predicates.filter((predicate) => predicate.alias === alias));
    const rows = table.rowCount.estimated;

    if (rows !== null && rows < POSTGRES_LIMITS.minTableRows) {
      if (scans.length > 0 && (predicates.length > 0 || shape.joins.length > 0 || shape.orderBy.length > 0)) {
        note('PG_SMALL_TABLE', table.name, `${table.name} is too small to need an index`,
          `It has about ${count(rows)} rows. Reading all of them takes PostgreSQL very little work, so an index would mostly add upkeep.`);
      }
      continue;
    }

    for (const node of scans) {
      const reading = readScan(node, plan, byId, rows);
      if (!reading) continue;
      if (SEQUENTIAL.has(node.operation)) {
        candidates.push(...sequentialScanCandidates(reading, reference, predicates, shape, byId, note));
      } else if (INDEXED.has(node.operation)) {
        const candidate = extendIndexCandidate(reading, reference, predicates, byId);
        if (candidate) candidates.push(candidate);
      }
    }
  }

  const recommendations: IndexRecommendation[] = [];
  for (const candidate of mergeCandidates(candidates)) {
    const { table } = candidate.reference;
    const existing = table.indexes.map(comparablePostgresIndex);
    const covering = findCovering(existing, candidate.columns);
    if (covering) {
      const used = plan.nodes.some((node) => node.index === covering.name);
      note('PG_ALREADY_INDEXED', table.name, `${covering.name} already covers ${table.name} (${list(candidate.columns)})`,
        used
          ? 'The plan uses it. Another index would only duplicate it.'
          : 'The plan does not use it, because PostgreSQL estimated that another way is cheaper. If the table changed a lot recently, ANALYZE updates the statistics that estimate is based on.');
      continue;
    }
    const recommendation = toRecommendation(candidate, plan.mode === 'actual', existing);
    for (const { reason } of shape.ignored) recommendation.limitations.push(`Not considered: ${reason}`);
    recommendations.push(recommendation);
  }

  if (recommendations.length === 0 && notes.length === 0) {
    note('PG_NO_CANDIDATE', null, 'Nothing in this plan points to a missing index',
      'No sequential scan discarded most of the rows it read, no sort could be replaced by reading an index in order, and no join read a whole table to find a few matches.');
  }
  return { recommendations, notes };
}

function readScan(node: PostgresPlanNode, plan: PostgresPlan, byId: Map<string, PostgresPlanNode>, tableRows: number | null): ScanReading | null {
  if (node.actual) {
    if (node.actual.loops === 0) return null;
    const removed = node.rowsRemoved.find(({ label }) => label === 'by Filter')?.total ?? 0;
    const kept = node.actual.totalRows;
    const read = kept + removed;
    return { node, kept, read, share: read > 0 ? kept / read : 1, loops: node.actual.loops, measured: true };
  }
  // Estimated plans give rows per process. Below a Gather, several processes share the work.
  const gather = ancestors(node, byId).find(({ operation }) => operation.startsWith('Gather'));
  const processes = gather ? Number(gather.raw['Workers Planned'] ?? 0) + 1 : 1;
  const kept = node.estimate.rows * processes;
  const read = Math.max(tableRows ?? kept, kept);
  return { node, kept, read, share: read > 0 ? kept / read : 1, loops: 1, measured: plan.mode === 'actual' };
}

function sequentialScanCandidates(
  reading: ScanReading,
  reference: TableReference,
  predicates: ColumnPredicate[],
  shape: QueryShape,
  byId: Map<string, PostgresPlanNode>,
  note: (ruleId: string, target: string | null, title: string, detail: string, nodeId?: string | null) => void,
): Candidate[] {
  const { node } = reading;
  const { table, alias } = reference;
  const selective = reading.share <= POSTGRES_LIMITS.selectiveShare && reading.read - reading.kept >= POSTGRES_LIMITS.minRowsAvoided;
  const scanText = describeScan(reading, table);
  const equalities = predicates.filter(({ kind }) => kind === 'equality');
  const ranges = predicates.filter(({ kind }) => kind === 'range');
  const sort = sortColumnsFor(reference, shape, table);
  const candidates: Candidate[] = [];

  if (predicates.length > 0 && selective) {
    candidates.push(filterCandidate(reading, reference, equalities, ranges, sort, shape, scanText));
  } else if (predicates.length > 0) {
    note('PG_UNSELECTIVE_SCAN', table.name, `The filter on ${table.name} keeps too much of the table for an index`,
      `${scanText} An index pays off when it avoids most of the table. Fetching ${percent(reading.share)} of the rows one by one through an index is usually slower than reading the table in order.`,
      node.id);
  } else if (node.raw.Filter !== undefined) {
    const reasons = shape.ignored.map(({ reason }) => reason).join(' ');
    note('PG_NOT_INDEXABLE', table.name, `The filter on ${table.name} cannot use a plain B-tree index`,
      `${scanText} ${reasons || 'Its condition is not a comparison of a column with a value.'}`, node.id);
  }

  // ORDER BY ... LIMIT without a selective filter: an index in sort order lets the scan stop early.
  if (!(predicates.length > 0 && selective) && sort.columns.length > 0) {
    const sortNode = ancestors(node, byId).find(({ operation }) => operation === 'Sort');
    if (sortNode && shape.limit !== null && shape.limit <= POSTGRES_LIMITS.maxTopN && reading.kept >= shape.limit * 10) {
      // An unselective equality still belongs in front: (status, total_cents) serves
      // WHERE status = 'delivered' ORDER BY total_cents LIMIT 20 completely.
      const leading = ranges.length === 0 ? equalities.map((predicate) => asColumn(predicate, 'equality')) : [];
      candidates.push({
        ruleId: 'PG_SORT_LIMIT',
        relatedRules: leading.length > 0 ? ['PG_MULTI_COLUMN_FILTER'] : [],
        reference,
        columns: [...leading, ...sort.columns],
        evidence: [
          { nodeId: node.id, text: scanText },
          { nodeId: sortNode.id, text: describeSort(sortNode, shape.limit) },
        ],
        reason: `The query wants ${shape.limit} rows in the order of ${list(sort.columns)}, but PostgreSQL has to read every candidate row and sort them to find those. A B-tree keeps its keys in order, so reading the index from one end returns rows already sorted, and the scan can stop after ${shape.limit}.`,
        benefits: [
          `PostgreSQL can read the first ${shape.limit} matching rows from the index and stop, instead of reading ${count(reading.read)} rows and sorting them.`,
          'The Sort step and its memory use disappear from the plan.',
        ],
        limitations: [
          'This helps because of LIMIT. Without it, every row would still be read, and through the index in random order.',
          ...(leading.length > 0 ? [] : ['If many rows fail other conditions of the query, the scan has to read further before it finds enough.']),
        ],
      });
    } else if (sortNode) {
      note('PG_SORT_ALL_ROWS', table.name, `Sorting ${table.name} is cheaper than reading it through an index`,
        `The query sorts all ${count(reading.kept)} rows it reads, with no small LIMIT. Reading them in index order would fetch each row separately, which is usually slower than reading the table and sorting it.`,
        sortNode.id);
    }
  }
  if (sort.problem) note('PG_SORT_NULLS', table.name, 'NULLS FIRST or LAST is not considered for an index', sort.problem);

  // A join whose other side has few rows: one index lookup each beats reading the whole table.
  for (const join of shape.joins) {
    const side = join.left.alias === alias ? join.left : join.right.alias === alias ? join.right : null;
    if (!side || candidates.some((candidate) => candidate.columns[0]?.name === side.column)) continue;
    const evidence = joinEvidence(reading, byId);
    if (!evidence) continue;
    const other = side === join.left ? join.right : join.left;
    const foreignKey = table.foreignKeys.some(({ columns }) => columns[0] === side.column);
    candidates.push({
      ruleId: 'PG_JOIN_COLUMN',
      relatedRules: [],
      reference,
      columns: [{ name: side.column, order: 'asc', role: 'join' }],
      evidence: [{ nodeId: node.id, text: scanText }, evidence],
      reason: `${table.name} is joined on ${side.column} = ${other.table}.${other.column}, and no index starts with ${side.column}, so PostgreSQL reads all of ${table.name} to find the matching rows.${foreignKey ? ` ${side.column} is a foreign key: PostgreSQL does not index foreign keys by itself.` : ''}`,
      benefits: [`PostgreSQL can look up the matching rows of ${table.name} for each row of ${other.table}, instead of reading the whole table.`],
      limitations: ['This pays off only while the other side of the join has few rows. When it has many, a hash join over the whole table can remain the better plan.'],
    });
  }

  if (candidates.length === 0 && predicates.length === 0 && node.raw.Filter === undefined && !sort.columns.length) {
    note('PG_ALL_ROWS_NEEDED', table.name, `Every row of ${table.name} that is read is used`,
      `${scanText} When the query needs all of them, no index can avoid reading them.`, node.id);
  }
  return candidates;
}

function filterCandidate(
  reading: ScanReading,
  reference: TableReference,
  equalities: ColumnPredicate[],
  ranges: ColumnPredicate[],
  sort: { columns: RecommendedColumn[] },
  shape: QueryShape,
  scanText: string,
): Candidate {
  const { table } = reference;
  const keys = equalities.map((predicate) => asColumn(predicate, 'equality'));
  const limitations: string[] = [];
  const relatedRules: string[] = [];

  // After equality keys, either the ORDER BY columns or one range column can follow.
  const range = ranges[0];
  const sortFits = sort.columns.length > 0 && (!range || (ranges.length === 1 && range.column === sort.columns[0]?.name));
  if (sortFits) {
    keys.push(...sort.columns);
    relatedRules.push('PG_SORT_LIMIT');
  } else if (range) {
    keys.push(asColumn(range, 'range'));
    if (sort.columns.length > 0) limitations.push(`The same index cannot also return rows in the order of ${list(sort.columns)}, because the range on ${range.column} comes first. PostgreSQL will still sort the matching rows, which are few.`);
  }
  if (ranges.length > (sortFits ? 0 : 1)) {
    const others = ranges.filter((item) => !keys.some(({ name }) => name === item.column)).map(({ column }) => column);
    if (others.length > 0) limitations.push(`Only one range condition can narrow a B-tree search. The conditions on ${others.join(', ')} are checked on the rows the index finds.`);
  }

  const derived = equalities.filter(({ derivedFrom }) => derivedFrom);
  const ruleId =
    derived.length > 0 && keys.length === 1
      ? 'PG_JOIN_COLUMN'
      : sortFits
        ? 'PG_FILTER_THEN_SORT'
        : keys.length > 1
          ? 'PG_MULTI_COLUMN_FILTER'
          : range
            ? 'PG_RANGE_FILTER'
            : 'PG_EQUALITY_FILTER';
  if (keys.length > 1 && ruleId !== 'PG_MULTI_COLUMN_FILTER') relatedRules.push('PG_MULTI_COLUMN_FILTER');

  const conditions = [...equalities, ...ranges].map(describePredicate).join(', ');
  const reasons = [`The query filters ${table.name} on ${conditions}, and no index serves that, so PostgreSQL reads the table and discards most of it.`];
  for (const { column, derivedFrom } of derived) {
    if (derivedFrom) reasons.push(`The value of ${column} comes from the join with ${derivedFrom.table}.${derivedFrom.column}: PostgreSQL infers it, as the plan's filter shows.`);
  }
  if (keys.length > 1) {
    reasons.push(sortFits
      ? `Equality columns come first, then the ORDER BY columns: within one ${equalities.map(({ column }) => column).join(', ')} value, the index keeps rows in sort order.`
      : 'Equality columns come first and the range column last, because a B-tree can narrow its search by every equality key, but by only one range after them.');
  }
  if (equalities.some(({ operator }) => operator === 'IN')) limitations.push('With IN, PostgreSQL searches the index once for each value in the list.');
  if (keys.length > 1) limitations.push(`A compound index serves queries on its leading columns. A query that filters only on ${keys.slice(1).map(({ name }) => name).join(' or ')} cannot use it to narrow the search.`);

  return {
    ruleId,
    relatedRules,
    reference,
    columns: keys,
    evidence: [{ nodeId: reading.node.id, text: scanText }],
    reason: reasons.join(' '),
    benefits: [
      `PostgreSQL can find the ${reading.measured ? '' : 'estimated '}${count(reading.kept)} matching rows through the index instead of reading ${count(reading.read)}.`,
      ...(sortFits ? [`The rows come out in ORDER BY order, so the Sort step can disappear${shape.limit !== null ? `, and the scan can stop after ${shape.limit}` : ''}.`] : []),
    ],
    limitations,
  };
}

/** Rule PG_EXTEND_INDEX: an index finds rows, but a filter then throws most of them away. */
function extendIndexCandidate(
  reading: ScanReading,
  reference: TableReference,
  predicates: ColumnPredicate[],
  byId: Map<string, PostgresPlanNode>,
): Candidate | null {
  const { node } = reading;
  const removed = reading.read - reading.kept;
  if (!reading.measured || removed < POSTGRES_LIMITS.minRowsAvoided || reading.share > POSTGRES_LIMITS.selectiveShare) return null;
  const indexName = node.index ?? node.childIds.map((id) => byId.get(id)?.index).find(Boolean);
  const used = reference.table.indexes.find(({ name }) => name === indexName);
  if (!used) return null;

  const equalities = predicates.filter(({ kind }) => kind === 'equality');
  const range = predicates.find(({ kind }) => kind === 'range');
  const keys = [...equalities.map((predicate) => asColumn(predicate, 'equality')), ...(range ? [asColumn(range, 'range')] : [])];
  const leading = used.keyColumns[0]?.column;
  if (!leading || !keys.some(({ name }) => name === leading) || keys.length <= 1) return null;

  return {
    ruleId: 'PG_EXTEND_INDEX',
    relatedRules: ['PG_MULTI_COLUMN_FILTER'],
    reference,
    columns: keys,
    evidence: [{ nodeId: node.id, text: `${node.operation} on ${reference.table.name} found ${count(reading.read)} rows through ${used.name}, and its filter discarded ${count(removed)} of them, keeping ${count(reading.kept)} (${percent(reading.share)}).` }],
    reason: `${used.name} narrows the search by ${used.keyColumns.map(({ definition }) => definition).join(', ')} only. The other conditions are checked row by row afterwards. An index on all the filtered columns finds the matching rows directly.`,
    benefits: [`PostgreSQL can find the ${count(reading.kept)} matching rows directly, instead of fetching ${count(reading.read)} and discarding most.`],
    limitations: [`A compound index serves queries on its leading columns. A query that filters only on ${keys.slice(1).map(({ name }) => name).join(' or ')} cannot use it to narrow the search.`],
  };
}

function joinEvidence(reading: ScanReading, byId: Map<string, PostgresPlanNode>): Evidence | null {
  const { node } = reading;
  let child: PostgresPlanNode = node;
  let parent = node.parentId ? byId.get(node.parentId) : undefined;
  while (parent && PASS_THROUGH.has(parent.operation) && parent.operation !== 'Hash') {
    child = parent;
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  if (!parent) return null;

  // The inner side of a nested loop runs once for each outer row.
  if (parent.operation.startsWith('Nested Loop') && parent.childIds[1] === child.id && reading.loops >= 2) {
    return { nodeId: parent.id, text: `${parent.operation} ran ${node.operation} on ${node.relation} ${count(reading.loops)} times, once for each row of its other side, reading ${count(reading.read)} rows in total.` };
  }

  // Any join that reads all of this table, but produces few rows: starting from the other
  // side and looking rows up through an index would read far less.
  let join = parent;
  if (parent.operation === 'Hash') {
    const hashParent = parent.parentId ? byId.get(parent.parentId) : undefined;
    if (!hashParent) return null;
    child = parent;
    join = hashParent;
  }
  if (!join.operation.includes('Join') && !join.operation.startsWith('Nested Loop')) return null;
  const joined = rowsOut(join);
  if (joined > reading.read * POSTGRES_LIMITS.selectiveShare || reading.read - joined < POSTGRES_LIMITS.minRowsAvoided) return null;

  // The lookups needed from the other side: its rows for a hash join, which reads it once.
  // For other joins, each output row needs at most one lookup.
  let lookups = joined;
  if (join.operation.includes('Hash')) {
    const otherId = join.childIds.find((id) => id !== child.id);
    const other = otherId ? byId.get(otherId) : undefined;
    const source = other?.operation === 'Hash' && other.childIds[0] ? byId.get(other.childIds[0]) : other;
    if (source) lookups = rowsOut(source);
  }
  if (lookups > POSTGRES_LIMITS.maxJoinLookups) return null;
  return {
    nodeId: join.id,
    text: reading.measured
      ? `${join.operation} produced ${count(joined)} rows, but read all ${count(reading.read)} rows of ${node.relation} to find them.`
      : `${join.operation} is expected to produce ${count(joined)} rows from all ${count(reading.read)} rows of ${node.relation}.`,
  };
}

function sortColumnsFor(reference: TableReference, shape: QueryShape, table: PostgresTable): { columns: RecommendedColumn[]; problem: string | null } {
  // One index can return rows in order only when all of ORDER BY is on this one table.
  if (shape.orderBy.length === 0 || shape.tables.length !== 1 || shape.orderBy.some(({ alias }) => alias !== reference.alias)) {
    return { columns: [], problem: null };
  }
  const nullable = shape.orderBy.filter(({ column, explicitNulls }) => explicitNulls && table.columns.find(({ name }) => name === column)?.nullable !== false);
  if (nullable.length > 0) {
    return { columns: [], problem: `ORDER BY ${nullable.map(({ column }) => column).join(', ')} has NULLS FIRST or LAST on a column that allows NULL. An index must then be built with the same NULLS order, which the advisor does not suggest.` };
  }
  // Read backwards, an ascending index returns DESC order. Only mixed directions need DESC keys.
  const allDescending = shape.orderBy.every(({ descending }) => descending);
  return {
    columns: shape.orderBy.map(({ column, descending }) => ({ name: column, order: descending && !allDescending ? 'desc' : 'asc', role: 'sort' as const })),
    problem: null,
  };
}

/** One recommendation per index. When one candidate's columns already serve another, they merge. */
function mergeCandidates(candidates: Candidate[]): Candidate[] {
  const merged: Candidate[] = [];
  const sorted = [...candidates].sort((a, b) => b.columns.length - a.columns.length);
  for (const candidate of sorted) {
    const into = merged.find(
      (existing) =>
        existing.reference.table.name === candidate.reference.table.name &&
        findCovering([asComparable(existing)], candidate.columns) !== undefined,
    );
    if (!into) {
      merged.push({ ...candidate, evidence: [...candidate.evidence], relatedRules: [...candidate.relatedRules] });
      continue;
    }
    for (const item of candidate.evidence) if (!into.evidence.some(({ text }) => text === item.text)) into.evidence.push(item);
    for (const rule of [candidate.ruleId, ...candidate.relatedRules]) {
      if (rule !== into.ruleId && !into.relatedRules.includes(rule)) into.relatedRules.push(rule);
    }
  }
  return merged;
}

const asComparable = (candidate: Candidate): ComparableIndex => ({
  name: 'candidate',
  keys: candidate.columns.map(({ name, order }) => ({ name, descending: order === 'desc' })),
  usable: true,
  essential: false,
});

const TITLES: Record<string, string> = {
  PG_EQUALITY_FILTER: 'Index the equality filter',
  PG_RANGE_FILTER: 'Index the range filter',
  PG_MULTI_COLUMN_FILTER: 'Compound index for several filters',
  PG_FILTER_THEN_SORT: 'Compound index for the filter and the order',
  PG_SORT_LIMIT: 'Index the ORDER BY for LIMIT',
  PG_JOIN_COLUMN: 'Index the join column',
  PG_EXTEND_INDEX: 'Extend an index with the other filtered columns',
};

function toRecommendation(candidate: Candidate, measured: boolean, existing: ComparableIndex[]): IndexRecommendation {
  const { table } = candidate.reference;
  const spec = { engine: 'postgres' as const, target: table.name, columns: candidate.columns.map(({ name, order }) => ({ name, order })) };
  const supersedes = supersededBy(existing, candidate.columns);
  const rows = table.rowCount.estimated;
  const columnNames = candidate.columns.map(({ name }) => name);
  const tradeoffs = [
    `Every INSERT and DELETE on ${table.name}, and every UPDATE of ${columnNames.join(' or ')}, must also update this index, which makes writes slower.`,
    `It takes disk space and room in the cache: one entry per row${rows !== null ? `, so about ${count(rows)} entries now` : ''}, growing with the table.`,
    `Building it reads the whole table, and a plain CREATE INDEX blocks writes to ${table.name} until it finishes. On a busy production table, CREATE INDEX CONCURRENTLY avoids that, at the cost of a slower build.`,
  ];
  if (supersedes.length > 0) {
    tradeoffs.push(`${supersedes.join(', ')} would then be mostly redundant, since this index starts with the same keys. Keeping both costs twice on every write. Check that no other query needs the smaller one before dropping it.`);
  }
  const limitations = [
    ...candidate.limitations,
    measured
      ? 'Based on one run of this query, with these values. A value that matches many more rows can make a sequential scan the better plan again.'
      : 'Based on the planner\u2019s estimates, not on a measured run. Use Actual to measure.',
    'PostgreSQL decides from its statistics whether to use an index. Explain the query again after creating it to see whether the plan changed.',
  ];
  return {
    id: `postgres:${table.name}:${candidate.columns.map(({ name, order }) => `${name}${order === 'desc' ? '-desc' : ''}`).join(',')}`,
    ruleId: candidate.ruleId,
    relatedRules: candidate.relatedRules.filter((rule) => rule !== candidate.ruleId),
    title: `${TITLES[candidate.ruleId] ?? 'Add an index'}: ${table.name} (${columnNames.join(', ')})`,
    engine: 'postgres',
    target: table.name,
    columns: candidate.columns,
    evidence: candidate.evidence,
    reason: candidate.reason,
    command: postgresCreateCommand(spec),
    spec,
    indexName: indexNameFor(spec),
    benefits: candidate.benefits,
    tradeoffs,
    limitations,
    basis: measured ? 'measured' : 'estimated',
    supersedes,
  };
}

function describeScan(reading: ScanReading, table: PostgresTable): string {
  const { node, kept, read, share, loops, measured } = reading;
  const name = `${node.operation} on ${table.name}`;
  if (!measured && share >= 0.999) return `${name} is expected to read all ${count(read)} rows.`;
  if (!measured) return `${name} is expected to keep about ${count(kept)} of ${count(read)} rows (${percent(share)}).`;
  const repeated = loops > 1 && !node.actual?.parallelProcesses ? ` It ran ${count(loops)} times.` : '';
  if (read === kept) return `${name} read ${count(read)} rows and used all of them.${repeated}`;
  return `${name} read ${count(read)} rows and kept ${count(kept)} (${percent(share)}), discarding ${count(read - kept)} with its filter.${repeated}`;
}

function describeSort(node: PostgresPlanNode, limit: number): string {
  const method = node.raw['Sort Method'];
  return `${node.operation}${typeof method === 'string' ? ` (${method})` : ''} ordered every row it was given to return the first ${limit}.`;
}

function describePredicate({ column, operator, kind }: ColumnPredicate): string {
  if (kind === 'range') return `${column} (${operator === 'BETWEEN' ? 'BETWEEN' : 'a range'})`;
  return `${column} (${operator === 'IN' ? 'an IN list' : 'equality'})`;
}

function asColumn(predicate: ColumnPredicate, role: RecommendedColumn['role']): RecommendedColumn {
  return { name: predicate.column, order: 'asc', role };
}

function uniqueColumns(predicates: ColumnPredicate[]): ColumnPredicate[] {
  const seen = new Set<string>();
  // Equalities first: a column compared with = and with < is best used as an equality.
  return [...predicates]
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'equality' ? -1 : 1))
    .filter(({ column }) => !seen.has(column) && Boolean(seen.add(column)));
}

function rowsOut(node: PostgresPlanNode): number {
  return node.actual ? node.actual.totalRows : node.estimate.rows;
}

function aliasOf(node: PostgresPlanNode): string | null {
  const alias = node.raw.Alias;
  return typeof alias === 'string' ? alias : node.relation;
}

function ancestors(node: PostgresPlanNode, byId: Map<string, PostgresPlanNode>): PostgresPlanNode[] {
  const result: PostgresPlanNode[] = [];
  for (let current = node.parentId ? byId.get(node.parentId) : undefined; current; current = current.parentId ? byId.get(current.parentId) : undefined) {
    result.push(current);
  }
  return result;
}
