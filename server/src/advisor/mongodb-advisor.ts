import type { AdvisorNote, Evidence, IndexRecommendation, RecommendedColumn } from '../types/advisor.js';
import type { ExecutionPlan, MongoPlanNode } from '../types/plan.js';
import type { MongoCollection } from '../types/schema.js';
import { comparableMongoIndex, findCovering, supersededBy } from './index-coverage.js';
import { indexNameFor, mongoCreateCommand } from './index-spec.js';
import type { AdvisorOutput } from './postgres-advisor.js';
import type { MongoQueryShape } from './mongodb-query-analysis.js';

export const MONGO_LIMITS = {
  minDocuments: 1_000,
  selectiveShare: 0.1,
  minExamined: 1_000,
  /** Examining this many keys or documents for each one returned is wasteful. */
  examinedRatio: 10,
  maxTopN: 1_000,
} as const;

type MongoPlan = Extract<ExecutionPlan, { engine: 'mongodb' }>;

interface Candidate {
  ruleId: string;
  relatedRules: string[];
  columns: RecommendedColumn[];
  evidence: Evidence[];
  reason: string;
  benefits: string[];
  limitations: string[];
}

const count = (value: number) => Math.round(value).toLocaleString('en-US');
const percent = (share: number) => (share < 0.001 ? 'under 0.1%' : `${(share * 100).toFixed(share < 0.01 ? 2 : 1)}%`);

export function adviseMongo(shape: MongoQueryShape, plan: MongoPlan, collection: MongoCollection | undefined): AdvisorOutput {
  const notes: AdvisorNote[] = [];
  const note = (ruleId: string, title: string, detail: string, nodeId: string | null = null) => {
    if (!notes.some((item) => item.ruleId === ruleId)) notes.push({ ruleId, target: shape.collection, title, detail, nodeId });
  };
  const ignored = shape.ignored.map(({ reason }) => reason).join(' ');

  if (!collection) {
    note('MONGO_UNKNOWN_COLLECTION', `${shape.collection} is not a demo collection`, 'The advisor only looks at the collections of the demo dataset.');
    return { recommendations: [], notes };
  }
  const documents = collection.documentCount.estimated ?? 0;
  if (documents < MONGO_LIMITS.minDocuments) {
    note('MONGO_SMALL_COLLECTION', `${collection.name} is too small to need an index`,
      `It has about ${count(documents)} documents. Reading all of them is cheap, so an index would mostly add upkeep.`);
    return { recommendations: [], notes };
  }

  const query = plan.nodes.filter(({ layer }) => layer === 'query');
  const collscan = query.find(({ operation }) => operation === 'COLLSCAN');
  const sortStage = plan.nodes.find(({ operation }) => operation === 'SORT' || operation === '$sort');
  const queryRoot = query.find(({ parentId }) => parentId === null || plan.nodes.find(({ id }) => id === parentId)?.layer === 'pipeline');
  const measured = plan.mode === 'actual';
  const returned = queryRoot?.stats?.nReturned ?? plan.summary.nReturned;
  const docsExamined = plan.summary.totalDocsExamined;
  const keysExamined = plan.summary.totalKeysExamined;
  const candidates: Candidate[] = [];
  const hasFilter = shape.predicates.length > 0;

  if (collscan && hasFilter) {
    if (!measured) {
      candidates.push({
        ...esr(shape, Boolean(sortStage)),
        ruleId: 'MONGO_UNINDEXED_FILTER',
        evidence: [{ nodeId: collscan.id, text: `The winning plan is a COLLSCAN of ${collection.name}, which reads every document, because no index starts with a filtered field.` }],
        benefits: ['MongoDB can find the matching documents through the index instead of reading the whole collection.'],
        limitations: ['An estimated MongoDB plan contains no counts, so the advisor cannot tell whether the filter is selective. Use Actual to measure: if most documents match, the index would not help.'],
      });
    } else {
      const examined = collscan.stats?.docsExamined ?? docsExamined ?? 0;
      const kept = collscan.stats?.nReturned ?? returned ?? 0;
      const share = examined > 0 ? kept / examined : 1;
      const text = `COLLSCAN of ${collection.name} examined ${count(examined)} documents and kept ${count(kept)} (${percent(share)}).`;
      if (examined >= MONGO_LIMITS.minExamined && share <= MONGO_LIMITS.selectiveShare) {
        candidates.push({
          ...esr(shape, Boolean(sortStage)),
          ruleId: 'MONGO_SELECTIVE_COLLSCAN',
          evidence: [{ nodeId: collscan.id, text }],
          benefits: [`MongoDB can find the ${count(kept)} matching documents through the index instead of examining ${count(examined)}.`],
          limitations: [],
        });
      } else {
        note('MONGO_UNSELECTIVE_COLLSCAN', `The filter on ${collection.name} keeps too much for an index`,
          `${text} Through an index, MongoDB would fetch nearly as many documents, one by one. MongoDB uses an index whenever one exists, even here, so creating one could make this query slower.`, collscan.id);
      }
    }
  } else if (collscan && !hasFilter && !sortStage) {
    note('MONGO_ALL_DOCUMENTS', `Every document of ${collection.name} is read`,
      `There is no filter at the start of the command that an index could use${ignored ? `. ${ignored}` : ', so reading the whole collection is expected.'}`, collscan.id);
  } else if (!collscan && hasFilter && measured && (docsExamined ?? 0) + (keysExamined ?? 0) > 0) {
    // An index is used, but MongoDB still examines far more than it returns.
    const examined = Math.max(docsExamined ?? 0, keysExamined ?? 0);
    const out = Math.max(returned ?? 0, 1);
    const ixscan = query.find(({ operation }) => operation === 'IXSCAN');
    if (examined >= MONGO_LIMITS.minExamined && examined / out >= MONGO_LIMITS.examinedRatio && ixscan) {
      const candidate = esr(shape, Boolean(sortStage));
      const usedIndex = collection.indexes.find(({ name }) => name === ixscan.index);
      const usedFields = usedIndex ? Object.keys(usedIndex.keys) : [];
      if (candidate.columns.some(({ name }) => !usedFields.includes(name))) {
        candidates.push({
          ...candidate,
          ruleId: 'MONGO_EXAMINED_RATIO',
          evidence: [{ nodeId: ixscan.id, text: `MongoDB examined ${count(docsExamined ?? 0)} documents and ${count(keysExamined ?? 0)} index keys through ${ixscan.index ?? 'an index'} to return ${count(returned ?? 0)}: about ${count(examined / out)} for each one returned.` }],
          reason: `${ixscan.index ?? 'The index'} narrows the search by ${usedFields.join(', ') || 'some fields'} only, and the other conditions are checked on each document it fetches. ${candidate.reason}`,
          benefits: ['MongoDB can narrow the search by all the filtered fields, and fetch only documents that match.'],
          limitations: [],
        });
      }
    }
  }

  if (sortStage && shape.sort.length > 0 && !candidates.some(({ columns }) => columns.some(({ role }) => role === 'sort'))) {
    const sorted = sortInput(sortStage, plan);
    const text = `${sortStage.operation} (blocking) had to collect ${sorted !== null ? `all ${count(sorted)} documents` : 'every document'} before it could return the first.`;
    if (shape.limit !== null && shape.limit <= MONGO_LIMITS.maxTopN) {
      candidates.push({
        ...esr(shape, true),
        ruleId: 'MONGO_BLOCKING_SORT',
        evidence: [{ nodeId: sortStage.id, text }],
        benefits: [`MongoDB can read documents in sort order from the index and stop after ${shape.limit}, with no in-memory sort.`],
        limitations: ['This helps because of the limit. Without it, every document would still be fetched, in index order.'],
      });
    } else if (!candidates.length) {
      note('MONGO_SORT_ALL', 'Sorting every document is not a case for an index',
        `${text} There is no small limit, so all documents are needed anyway. An index would avoid the in-memory sort, which matters when it approaches MongoDB's 100 MB sort limit, but it would fetch each document separately.`, sortStage.id);
    }
  }

  const recommendations: IndexRecommendation[] = [];
  const existing = collection.indexes.map(comparableMongoIndex);
  for (const candidate of candidates) {
    if (candidate.columns.length === 0) continue;
    const covering = findCovering(existing, candidate.columns);
    if (covering) {
      note('MONGO_ALREADY_INDEXED', `${covering.name} already covers these fields`,
        plan.nodes.some(({ index }) => index === covering.name)
          ? 'The plan uses it. Another index would only duplicate it.'
          : 'The plan does not use it. MongoDB tried the candidate plans and found another one faster for this query.');
      continue;
    }
    if (sortStage && candidate.columns.some(({ role }) => role === 'sort') && candidate.ruleId !== 'MONGO_BLOCKING_SORT') {
      candidate.relatedRules.push('MONGO_BLOCKING_SORT');
      candidate.evidence.push({ nodeId: sortStage.id, text: `${sortStage.operation} sorted the matching documents in memory.` });
    }
    const recommendation = toRecommendation(candidate, collection, measured, existing);
    for (const { reason } of shape.ignored) recommendation.limitations.push(`Not considered: ${reason}`);
    recommendations.push(recommendation);
  }

  if (ignored && recommendations.length === 0 && !notes.some(({ ruleId }) => ruleId === 'MONGO_ALL_DOCUMENTS')) {
    note('MONGO_NOT_INDEXABLE', 'Some conditions were not considered', ignored);
  }
  if (recommendations.length === 0 && notes.length === 0) {
    note('MONGO_NO_CANDIDATE', 'Nothing in this plan points to a missing index',
      'No collection scan discarded most documents, no index examined far more than it returned, and no in-memory sort could be avoided.');
  }
  return { recommendations, notes };
}

/**
 * Equality, Sort, Range: MongoDB's guideline for the order of compound keys. Equality keys
 * narrow the search to one block of the index, where entries are already in sort order. A
 * range key before the sort keys would break that order, so ranges come last.
 */
function esr(shape: MongoQueryShape, withSort: boolean): Pick<Candidate, 'columns' | 'reason' | 'relatedRules'> {
  const sort = withSort ? shape.sort : [];
  // $in is several equalities. Followed by a sort, its results come in several blocks, so
  // it behaves like a range: it goes after the sort keys.
  const equality = shape.predicates.filter(({ kind }) => kind === 'equality' || (kind === 'in' && sort.length === 0));
  const ranges = shape.predicates.filter(({ kind, field }) => (kind === 'range' || (kind === 'in' && sort.length > 0)) && !sort.some((item) => item.field === field));
  const allDescending = sort.length > 0 && sort.every(({ descending }) => descending);

  const columns: RecommendedColumn[] = [
    ...equality.map(({ field }) => ({ name: field, order: 'asc' as const, role: 'equality' as const })),
    ...sort
      .filter(({ field }) => !equality.some((item) => item.field === field))
      .map(({ field, descending }) => ({ name: field, order: descending && !allDescending ? ('desc' as const) : ('asc' as const), role: 'sort' as const })),
    ...ranges.slice(0, 1).map(({ field }) => ({ name: field, order: 'asc' as const, role: 'range' as const })),
  ];

  const parts = [`The query filters ${shape.collection} on ${shape.predicates.map(({ field, kind }) => `${field} (${kind})`).join(', ') || 'nothing'}${sort.length ? ` and sorts on ${sort.map(({ field }) => field).join(', ')}` : ''}, and no index serves that.`];
  if (columns.length > 1) parts.push('The keys follow MongoDB\u2019s Equality, Sort, Range guideline: equality fields first, then sort fields, then the range field.');
  if (ranges.length > 1) parts.push(`Only ${ranges[0]?.field} is used as the range key. The other range conditions are checked on the entries the index finds.`);
  return { columns, reason: parts.join(' '), relatedRules: columns.length > 1 ? ['MONGO_ESR_ORDER'] : [] };
}

function sortInput(sortStage: MongoPlanNode, plan: MongoPlan): number | null {
  const child = plan.nodes.find(({ id }) => id === sortStage.childIds[0]);
  return child?.stats?.nReturned ?? null;
}

const TITLES: Record<string, string> = {
  MONGO_SELECTIVE_COLLSCAN: 'Index the selective filter',
  MONGO_UNINDEXED_FILTER: 'Index the unindexed filter',
  MONGO_EXAMINED_RATIO: 'Compound index to examine fewer documents',
  MONGO_BLOCKING_SORT: 'Index the sort to avoid an in-memory sort',
};

function toRecommendation(
  candidate: Candidate,
  collection: MongoCollection,
  measured: boolean,
  existing: ReturnType<typeof comparableMongoIndex>[],
): IndexRecommendation {
  const spec = { engine: 'mongodb' as const, target: collection.name, columns: candidate.columns.map(({ name, order }) => ({ name, order })) };
  const supersedes = supersededBy(existing, candidate.columns);
  const fields = candidate.columns.map(({ name }) => name);
  const arrays = fields.filter((field) => collection.fields.some(({ path }) => path.includes('[]') && path.replaceAll('[]', '') === field));

  const tradeoffs = [
    `Every insert and delete in ${collection.name}, and every update of ${fields.join(' or ')}, must also update this index, which makes writes slower.`,
    `It takes disk space and memory: MongoDB works best when its indexes fit in RAM. About one entry per document${arrays.length ? ', and one per array element for array fields' : ''}, so at least ${count(collection.documentCount.estimated ?? 0)} entries now.`,
    'Building it reads the whole collection. MongoDB builds indexes without blocking reads and writes for most of the build, but it adds load while it runs.',
  ];
  if (supersedes.length > 0) {
    tradeoffs.push(`${supersedes.join(', ')} would then be mostly redundant, since this index starts with the same keys. Check that no other query needs the smaller one before dropping it.`);
  }
  const limitations = [
    ...candidate.limitations,
    ...(arrays.length > 0 ? [`${arrays.join(', ')} is inside an array, so this is a multikey index with one entry per element. A compound index can contain at most one array field.`] : []),
    ...(fields.length > 1 ? [`A compound index serves queries on its leading fields. A query on only ${fields.slice(1).join(' or ')} cannot use it to narrow the search.`] : []),
    measured
      ? 'Based on one run of this command, with these values. Values that match many more documents may still be read faster without an index.'
      : 'Based on the plan MongoDB chose, without measurements.',
    'MongoDB chooses between candidate plans by trying them. Explain the command again after creating the index to see whether it is used.',
  ];
  return {
    id: `mongodb:${collection.name}:${candidate.columns.map(({ name, order }) => `${name}${order === 'desc' ? '-desc' : ''}`).join(',')}`,
    ruleId: candidate.ruleId,
    relatedRules: [...new Set(candidate.relatedRules)].filter((rule) => rule !== candidate.ruleId),
    title: `${TITLES[candidate.ruleId] ?? 'Add an index'}: ${collection.name} (${fields.join(', ')})`,
    engine: 'mongodb',
    target: collection.name,
    columns: candidate.columns,
    evidence: candidate.evidence,
    reason: candidate.reason,
    command: mongoCreateCommand(spec),
    spec,
    indexName: indexNameFor(spec),
    benefits: candidate.benefits,
    tradeoffs,
    limitations,
    basis: measured ? 'measured' : 'estimated',
    supersedes,
  };
}
