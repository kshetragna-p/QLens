import type { ExecutionPlan, MongoPlanNode, PlanDiagnostic } from '../types/plan.js';
import { formatCount } from './plan-values.js';

type MongoPlan = Extract<ExecutionPlan, { engine: 'mongodb' }>;
type Add = (node: MongoPlanNode | null, diagnostic: Omit<PlanDiagnostic, 'nodeId'>) => void;

/** Stages whose output count says nothing about how selective the query was. */
const SUMMARISING = /^(GROUP|COUNT|COUNT_SCAN|\$group|\$count|\$bucket|\$bucketAuto|\$sortByCount|\$facet)$/;

/** Signals worth a look, not verdicts. MongoDB has no cost model to compare them with. */
export function diagnoseMongoPlan(plan: MongoPlan): PlanDiagnostic[] {
  const found: PlanDiagnostic[] = [];
  const add: Add = (node, rest) => found.push({ nodeId: node?.id ?? null, ...rest });
  const summarises = plan.nodes.some((node) => SUMMARISING.test(node.operation));

  for (const node of plan.nodes) {
    blockingSort(node, add);
    if (plan.mode === 'actual') {
      selectiveCollectionScan(node, summarises, add);
      usedDisk(node, add);
      lookupScans(node, add);
    } else if (node.operation === 'COLLSCAN' && node.facts.some(({ label }) => label === 'filter')) {
      add(node, {
        code: 'MONGO_COLLSCAN',
        severity: 'info',
        title: 'Collection scan',
        detail: 'MongoDB plans to read every document and test it against the filter. Profile the query to see how many it keeps.',
      });
    }
  }
  if (plan.mode === 'actual' && !summarises) examinedRatio(plan, found, add);

  if (plan.summary.rejectedPlans > 0) {
    add(null, {
      code: 'MONGO_REJECTED_PLANS',
      severity: 'info',
      title: `${plan.summary.rejectedPlans} other plan${plan.summary.rejectedPlans === 1 ? ' was' : 's were'} considered`,
      detail: 'MongoDB tried the candidate plans briefly and kept the one that produced results fastest. The raw JSON lists the rejected ones.',
    });
  }
  return found;
}

function selectiveCollectionScan(node: MongoPlanNode, summarises: boolean, add: Add): void {
  const examined = node.stats?.docsExamined ?? 0;
  const returned = node.stats?.nReturned ?? 0;
  if (node.operation !== 'COLLSCAN' || summarises || examined < 1_000 || returned / examined > 0.1) return;
  add(node, {
    code: 'MONGO_SELECTIVE_COLLSCAN',
    severity: 'warning',
    title: `Examined ${formatCount(examined)} documents to return ${formatCount(returned)}`,
    detail: `The collection scan reads every document in ${node.relation ?? 'the collection'}. An index on the filtered fields may let MongoDB read only the matching documents. On a small collection a scan can still be the fastest choice.`,
  });
}

function examinedRatio(plan: MongoPlan, found: PlanDiagnostic[], add: Add): void {
  const { totalDocsExamined: docs, totalKeysExamined: keys, nReturned } = plan.summary;
  if (nReturned === null || found.some(({ code }) => code === 'MONGO_SELECTIVE_COLLSCAN')) return;
  const returned = Math.max(nReturned, 1);
  // Documents and keys usually move together. Report the larger, once.
  const [examined, noun] = (keys ?? 0) > (docs ?? 0) ? [keys, 'index keys'] : [docs, 'documents'];
  if (examined !== null && examined >= 1_000 && examined / returned >= 10) {
    add(null, {
      code: 'MONGO_EXAMINED_RATIO',
      severity: 'warning',
      title: `${formatCount(examined / returned)} ${noun} examined for each document returned`,
      detail: `MongoDB examined ${formatCount(docs ?? 0)} documents and ${formatCount(keys ?? 0)} index keys, and returned ${formatCount(nReturned)}. The index used may not match the filter well, so MongoDB reads entries and then discards them. An index whose fields match the filter and sort more closely examines fewer.`,
    });
  }
}

function blockingSort(node: MongoPlanNode, add: Add): void {
  if (node.operation !== 'SORT' && node.operation !== '$sort') return;
  add(node, {
    code: 'MONGO_BLOCKING_SORT',
    severity: 'warning',
    title: 'Blocking sort',
    detail: 'MongoDB must collect every input document before it can return the first sorted one, and holds them in memory (or on disk beyond 100 MB). An index on the sort fields would return documents already in order.',
  });
}

function usedDisk(node: MongoPlanNode, add: Add): void {
  const spilled = node.stats?.other.find(({ label }) => label === 'usedDisk' || label === 'spills');
  if (!spilled || spilled.value === 'false' || spilled.value === '0') return;
  add(node, {
    code: 'MONGO_USED_DISK',
    severity: 'warning',
    title: 'Wrote to disk while running',
    detail: 'The stage did not fit in its memory limit and wrote temporary data to disk, which is much slower.',
  });
}

function lookupScans(node: MongoPlanNode, add: Add): void {
  const scans = Number(node.stats?.other.find(({ label }) => label === 'collectionScans')?.value.replaceAll(',', ''));
  if (node.operation !== '$lookup' || !(scans > 0)) return;
  add(node, {
    code: 'MONGO_LOOKUP_COLLSCAN',
    severity: 'warning',
    title: `$lookup scanned ${node.relation ?? 'the other collection'} ${formatCount(scans)} times`,
    detail: 'Without an index on the foreignField, every input document causes a full scan of the joined collection.',
  });
}
