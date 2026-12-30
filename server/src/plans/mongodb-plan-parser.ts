import type { ExecutionPlan, Fact, MongoPlanNode, MongoStageStats, PlanMode } from '../types/plan.js';
import { diagnoseMongoPlan } from './mongodb-diagnostics.js';
import { describe, isObject, numberOf, textOf, type JsonObject } from './plan-values.js';

type MongoPlan = Extract<ExecutionPlan, { engine: 'mongodb' }>;

/** Keys under which explain output nests the stages that feed a stage. */
const CHILD_KEYS = ['inputStage', 'inputStages', 'outerStage', 'innerStage', 'thenStage', 'elseStage'];

/** Statistics that the shared model names. Every other number becomes an "other" fact. */
const NAMED_STATS = ['nReturned', 'executionTimeMillisEstimate', 'docsExamined', 'keysExamined', 'totalDocsExamined', 'totalKeysExamined'];

/** Numbers that describe the plan rather than measure it. */
const PLAN_NUMBERS = new Set(['planNodeId', 'limitAmount', 'skipAmount', 'memLimit', 'nodeId']);

/** Flags that are measured while running, so they are statistics and not plan facts. */
const STAT_FLAGS = new Set(['usedDisk', 'isEOF', 'failed']);

interface Draft {
  operation: string;
  layer: MongoPlanNode['layer'];
  raw: JsonObject;
  stats: MongoStageStats | null;
  relation: string | null;
  children: Draft[];
}

/**
 * Turns the output of the explain command into the shared plan model.
 *
 * MongoDB reports plans in several shapes, and any field can be missing:
 *   - find with the classic engine: a tree under queryPlanner.winningPlan, repeated with
 *     statistics under executionStats.executionStages.
 *   - the slot-based engine (SBE), used for $group and $lookup: winningPlan.queryPlan holds
 *     the readable tree, and executionStages holds lower-level stages that refer back to it by
 *     planNodeId.
 *   - aggregate: a "stages" list, where the first stage ($cursor) holds a query plan and the
 *     rest ran in the aggregation framework. When MongoDB absorbs every stage, the list is
 *     absent and the output looks like a find.
 */
export function parseMongoPlan(raw: unknown, mode: PlanMode): MongoPlan {
  if (!isObject(raw)) throw new Error('The output is not an object');

  const stages = Array.isArray(raw.stages) ? raw.stages.filter(isObject) : null;
  const cursor = stages && isObject(stages[0]?.$cursor) ? stages[0].$cursor : raw;
  const queryPlanner = isObject(cursor.queryPlanner) ? cursor.queryPlanner : {};
  const executionStats = isObject(cursor.executionStats) ? cursor.executionStats : null;
  const namespace = textOf(queryPlanner.namespace);
  const collection = namespace ? namespace.slice(namespace.indexOf('.') + 1) : null;

  const winning = isObject(queryPlanner.winningPlan) ? queryPlanner.winningPlan : {};
  const queryEngine = isObject(winning.queryPlan) ? 'sbe' : textOf(winning.stage) ? 'classic' : 'unknown';
  let root = buildQueryTree(winning, executionStats, queryEngine, mode, collection);

  // Pipeline stages after the query layer form a chain: each one reads the one before.
  const pipeline = (stages ?? []).slice(stages && isObject(stages[0]?.$cursor) ? 1 : 0);
  for (const stage of pipeline) {
    const name = Object.keys(stage).find((key) => key.startsWith('$')) ?? 'stage';
    const spec = stage[name];
    root = {
      operation: name,
      layer: 'pipeline',
      raw: stage,
      stats: mode === 'actual' ? readStats(stage, [name]) : null,
      relation: name === '$lookup' && isObject(spec) ? textOf(spec.from) : null,
      children: root ? [root] : [],
    };
  }
  root ??= { operation: 'Empty plan', layer: 'query', raw: {}, stats: null, relation: null, children: [] };

  const nodes: MongoPlanNode[] = [];
  flatten(root, '1', null, nodes);

  const plan: MongoPlan = {
    engine: 'mongodb',
    mode,
    rootId: '1',
    nodes,
    summary: {
      namespace,
      queryEngine,
      explainVersion: textOf(raw.explainVersion) ?? textOf(cursor.explainVersion),
      executionTimeMs: numberOf(executionStats?.executionTimeMillis),
      nReturned: numberOf(executionStats?.nReturned),
      totalDocsExamined: numberOf(executionStats?.totalDocsExamined),
      totalKeysExamined: numberOf(executionStats?.totalKeysExamined),
      rejectedPlans: Array.isArray(queryPlanner.rejectedPlans) ? queryPlanner.rejectedPlans.length : 0,
      pipelineStages: pipeline.length,
    },
    diagnostics: [],
    raw,
  };
  plan.diagnostics = diagnoseMongoPlan(plan);
  for (const diagnostic of plan.diagnostics) {
    plan.nodes.find(({ id }) => id === diagnostic.nodeId)?.diagnostics.push(diagnostic);
  }
  return plan;
}

function buildQueryTree(
  winning: JsonObject,
  executionStats: JsonObject | null,
  queryEngine: MongoPlan['summary']['queryEngine'],
  mode: PlanMode,
  collection: string | null,
): Draft | null {
  const executed = isObject(executionStats?.executionStages) ? executionStats.executionStages : null;

  if (queryEngine === 'classic') {
    // The executed tree has the same stages as the winning plan, with statistics added.
    return toDraft(mode === 'actual' && executed ? executed : winning, mode, collection);
  }
  if (queryEngine === 'sbe') {
    const statsByNode = new Map<number, JsonObject[]>();
    if (executed && mode === 'actual') collectByPlanNodeId(executed, statsByNode);
    return toDraft(winning.queryPlan as JsonObject, mode, collection, statsByNode);
  }
  // A shape this parser does not know. Show what there is rather than nothing.
  return executed ? toDraft(executed, mode, collection) : null;
}

function toDraft(stage: JsonObject, mode: PlanMode, collection: string | null, statsByNode?: Map<number, JsonObject[]>): Draft {
  const own = Object.fromEntries(Object.entries(stage).filter(([key]) => !CHILD_KEYS.includes(key)));
  const operation = textOf(own.stage) ?? 'UNKNOWN';
  const planNodeId = numberOf(own.planNodeId);
  const reads = /SCAN|FETCH|LOOKUP|IDHACK|EXPRESS/.test(operation);
  let stats: MongoStageStats | null = null;
  if (mode === 'actual') {
    // For SBE, several low-level stages implement one plan node, linked by planNodeId.
    const executed = statsByNode && planNodeId !== null ? statsByNode.get(planNodeId) : undefined;
    if (!statsByNode) stats = readStats(own, []);
    else if (executed) stats = readSbeStats(executed);
  }

  return {
    operation,
    layer: 'query',
    raw: own,
    stats,
    relation: textOf(own.foreignCollection) ?? (reads ? collection : null),
    children: childStages(stage).map((child) => toDraft(child, mode, collection, statsByNode)),
  };
}

/** Groups the low-level SBE stages by the plan node they implement, outermost first. */
function collectByPlanNodeId(stage: JsonObject, found: Map<number, JsonObject[]>): void {
  const id = numberOf(stage.planNodeId);
  if (id !== null) found.set(id, [...(found.get(id) ?? []), stage]);
  for (const child of childStages(stage)) collectByPlanNodeId(child, found);
}

/**
 * The outermost stage produces the plan node's output, so its count and time are the node's.
 * The other stages' numbers are listed under their own names, for example "scan numReads",
 * because SBE does not report docsExamined for a plan node.
 */
function readSbeStats(stages: JsonObject[]): MongoStageStats {
  const [outer, ...inner] = stages as [JsonObject, ...JsonObject[]];
  const stats = readStats(outer, []);
  for (const stage of inner) {
    const name = textOf(stage.stage) ?? 'stage';
    for (const fact of readStats(stage, ['nReturned', 'executionTimeMillisEstimate', 'opens', 'closes', 'saveState', 'restoreState', 'isEOF']).other) {
      stats.other.push({ label: `${name} ${fact.label}`, value: fact.value });
    }
  }
  return stats;
}

function childStages(stage: JsonObject): JsonObject[] {
  return CHILD_KEYS.flatMap((key) => {
    const value = stage[key];
    if (Array.isArray(value)) return value.filter(isObject);
    return isObject(value) ? [value] : [];
  });
}

function readStats(stage: JsonObject, skip: string[]): MongoStageStats {
  const other: Fact[] = [];
  for (const [label, value] of Object.entries(stage)) {
    if (NAMED_STATS.includes(label) || PLAN_NUMBERS.has(label) || skip.includes(label) || CHILD_KEYS.includes(label)) continue;
    const number = numberOf(value);
    if (number !== null) other.push({ label, value: number.toLocaleString('en-US') });
    else if (typeof value === 'boolean') other.push({ label, value: String(value) });
  }
  return {
    nReturned: numberOf(stage.nReturned),
    executionTimeMillisEstimate: numberOf(stage.executionTimeMillisEstimate),
    docsExamined: numberOf(stage.docsExamined) ?? numberOf(stage.totalDocsExamined),
    keysExamined: numberOf(stage.keysExamined) ?? numberOf(stage.totalKeysExamined),
    other,
  };
}

function flatten(draft: Draft, id: string, parentId: string | null, nodes: MongoPlanNode[]): void {
  const node: MongoPlanNode = {
    engine: 'mongodb',
    id,
    parentId,
    childIds: draft.children.map((_, index) => `${id}.${index + 1}`),
    operation: draft.operation,
    target: targetOf(draft),
    relation: draft.relation,
    index: textOf(draft.raw.indexName),
    role: null,
    facts: factsOf(draft),
    diagnostics: [],
    raw: draft.raw,
    layer: draft.layer,
    stats: draft.stats,
  };
  nodes.push(node);
  draft.children.forEach((child, index) => flatten(child, `${id}.${index + 1}`, id, nodes));
}

function targetOf({ relation, raw }: Draft): string | null {
  const index = textOf(raw.indexName);
  if (index && relation) return `${relation} using ${index}`;
  return index ?? relation;
}

/** Plan descriptions, as opposed to statistics: strings, flags and small objects. */
function factsOf({ raw, layer, operation }: Draft): Fact[] {
  const source = layer === 'pipeline' && isObject(raw[operation]) ? raw[operation] : raw;
  const facts: Fact[] = [];
  for (const [label, value] of Object.entries(source)) {
    if (label === 'stage' || NAMED_STATS.includes(label) || label === 'planNodeId') continue;
    // In an executed tree, numbers are statistics and are listed there instead.
    if ((numberOf(value) !== null && !PLAN_NUMBERS.has(label)) || STAT_FLAGS.has(label)) continue;
    if (value === undefined || (isObject(value) && Object.keys(value).length === 0)) continue;
    facts.push({ label, value: describe(value) });
  }
  return facts;
}
