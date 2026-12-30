// The execution plan API contract. client/src/types/plan.ts mirrors this file.
//
// One tree structure for both databases, but separate metrics for each: a PostgreSQL cost and
// a MongoDB "works" count measure different things, and putting them in shared fields would
// suggest they can be compared.
import type { QueryExecution } from './query.js';

/** estimated: the plan the database would use, without running the query. actual: run it. */
export type PlanMode = 'estimated' | 'actual';

export interface PlanDiagnostic {
  /** Stable identifier, for example PG_ROW_ESTIMATE. */
  code: string;
  /** warning: worth a look. info: context. Neither proves a performance problem. */
  severity: 'warning' | 'info';
  /** The node it is about, or null for the plan as a whole. */
  nodeId: string | null;
  title: string;
  detail: string;
}

export interface Fact {
  label: string;
  value: string;
}

interface PlanNodeBase {
  /** Position in the tree: "1" is the root, "1.2" its second child. */
  id: string;
  parentId: string | null;
  childIds: string[];
  /** As the database names it, for example "Hash Join" or "IXSCAN". */
  operation: string;
  /** What it works on, for example "orders using orders_pkey". */
  target: string | null;
  relation: string | null;
  index: string | null;
  /** Why it is a child, when it is not ordinary input. For example "SubPlan 1". */
  role: string | null;
  /** Descriptions from the plan: conditions, keys, sort order and so on. */
  facts: Fact[];
  diagnostics: PlanDiagnostic[];
  /** This node exactly as the database reported it, without its children. */
  raw: Record<string, unknown>;
}

export interface PostgresEstimate {
  /** In the planner's cost units, not in milliseconds. */
  startupCost: number;
  totalCost: number;
  /** Rows for one execution of the node. */
  rows: number;
  /** Average row size in bytes. */
  width: number;
}

export interface PostgresActual {
  loops: number;
  /** Processes that shared the loops, below a Gather. null outside parallel parts of the plan. */
  parallelProcesses: number | null;
  /** PostgreSQL reports times and rows as an average for one loop. */
  startupTimeMs: number;
  totalTimeMsPerLoop: number;
  rowsPerLoop: number;
  /** rowsPerLoop x loops. */
  totalRows: number;
  /** Time including all children, over all loops. */
  inclusiveTimeMs: number;
  /** inclusiveTimeMs minus the children's inclusive times. Never added up from inclusive times. */
  selfTimeMs: number;
  /** Share of the query's execution time spent in this node alone, from 0 to 1. */
  selfShare: number | null;
  /** False when the times can only be approximated. `timingNote` says why. */
  timingExact: boolean;
  timingNote: string | null;
}

export interface PostgresBuffers {
  /** Blocks of 8 kB. Counts include all children, like times. */
  sharedHit: number;
  sharedRead: number;
  sharedDirtied: number;
  sharedWritten: number;
  localHit: number;
  localRead: number;
  tempRead: number;
  tempWritten: number;
}

export interface PostgresPlanNode extends PlanNodeBase {
  engine: 'postgres';
  estimate: PostgresEstimate;
  /** null in an estimated plan. loops is 0 when the node never ran. */
  actual: PostgresActual | null;
  /** Rows a condition discarded, as reported (per loop) and in total. */
  rowsRemoved: { label: string; perLoop: number; total: number }[];
  buffers: PostgresBuffers | null;
}

export interface MongoStageStats {
  nReturned: number | null;
  /** Rounded to whole milliseconds by MongoDB, and includes the stages below. */
  executionTimeMillisEstimate: number | null;
  docsExamined: number | null;
  keysExamined: number | null;
  /** Every other number or flag the database reported for this stage. */
  other: Fact[];
}

export interface MongoPlanNode extends PlanNodeBase {
  engine: 'mongodb';
  /** query: chosen by the query planner. pipeline: run afterwards by the aggregation framework. */
  layer: 'query' | 'pipeline';
  /** null in an estimated plan, or when MongoDB reported nothing for this stage. */
  stats: MongoStageStats | null;
}

export interface PostgresPlanSummary {
  planningTimeMs: number | null;
  /** Reported by PostgreSQL. Includes measuring overhead, so a plain run is usually faster. */
  executionTimeMs: number | null;
  totalCost: number;
  estimatedRows: number;
  actualRows: number | null;
  buffers: PostgresBuffers | null;
  /** Settings that differ from the default and affect planning. */
  settings: Fact[];
}

export interface MongoPlanSummary {
  namespace: string | null;
  /** classic or sbe (the slot-based engine). They report stages differently. */
  queryEngine: 'classic' | 'sbe' | 'unknown';
  explainVersion: string | null;
  executionTimeMs: number | null;
  nReturned: number | null;
  totalDocsExamined: number | null;
  totalKeysExamined: number | null;
  rejectedPlans: number;
  /** Pipeline stages that ran after the query layer. */
  pipelineStages: number;
}

interface PlanBase {
  mode: PlanMode;
  rootId: string;
  diagnostics: PlanDiagnostic[];
  /** The database's complete explain output, unchanged. */
  raw: unknown;
}

export type ExecutionPlan =
  | (PlanBase & { engine: 'postgres'; nodes: PostgresPlanNode[]; summary: PostgresPlanSummary })
  | (PlanBase & { engine: 'mongodb'; nodes: MongoPlanNode[]; summary: MongoPlanSummary });

export type PlanNode = PostgresPlanNode | MongoPlanNode;

/** The response of POST /api/databases/:engine/explain. */
export type PlanResult = QueryExecution & { mode: PlanMode; plan: ExecutionPlan };
