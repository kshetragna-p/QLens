// The index advisor's API contract. client/src/types/advisor.ts mirrors this file.
import type { DatabaseEngine } from './engine.js';
import type { ExecutionPlan, PlanMode } from './plan.js';
import type { QueryExecution } from './query.js';

export type IndexOrder = 'asc' | 'desc';

/** One key of an index. The server builds every command from this, never from text. */
export interface IndexColumnSpec {
  /** A column, or a dotted field path in MongoDB. */
  name: string;
  order: IndexOrder;
}

export interface IndexSpec {
  engine: DatabaseEngine;
  /** A table in the shop schema, or a collection of the demo dataset. */
  target: string;
  columns: IndexColumnSpec[];
}

/** Why a column is in a recommended index, which also decides its position. */
export type ColumnRole = 'equality' | 'sort' | 'range' | 'join';

export interface RecommendedColumn extends IndexColumnSpec {
  role: ColumnRole;
}

export interface Evidence {
  /** The plan node it comes from, if any. */
  nodeId: string | null;
  text: string;
}

export interface IndexRecommendation {
  /** Stable for the same index: engine, target and columns. */
  id: string;
  /** The rule that produced it. INDEX_ADVISOR.md describes each one. */
  ruleId: string;
  /** Other rules that point to the same index. */
  relatedRules: string[];
  title: string;
  engine: DatabaseEngine;
  target: string;
  columns: RecommendedColumn[];
  evidence: Evidence[];
  reason: string;
  /** The exact command QLens would run, generated from `spec`. */
  command: string;
  spec: IndexSpec;
  indexName: string;
  benefits: string[];
  tradeoffs: string[];
  limitations: string[];
  /** Whether the plan's numbers were measured (actual plan) or estimated. */
  basis: 'measured' | 'estimated';
  /** Existing indexes whose keys are a prefix of this one, so most of their uses it could take over. */
  supersedes: string[];
}

/** Something the advisor looked at and decided against, with the reason. */
export interface AdvisorNote {
  ruleId: string;
  target: string | null;
  title: string;
  detail: string;
  nodeId: string | null;
}

export type AdviceResult = QueryExecution & {
  mode: PlanMode;
  plan: ExecutionPlan;
  recommendations: IndexRecommendation[];
  notes: AdvisorNote[];
};

/** An index on a demo table or collection, and whether the demo controls may drop it. */
export interface ListedIndex {
  target: string;
  name: string;
  /** SQL definition, or the key pattern as JSON. */
  definition: string;
  createdByQLens: boolean;
  /** Why the page will not drop it. Null if it may. */
  protectedReason: string | null;
}

export interface IndexChange {
  id: string;
  action: 'create' | 'drop';
  indexName: string;
  target: string;
  columns: IndexColumnSpec[];
  command: string;
  succeeded: boolean;
  errorMessage: string | null;
  durationMs: number | null;
  changedAt: string;
}

export interface IndexOverview {
  engine: DatabaseEngine;
  /** False when no maintenance user is configured. The advisor still works. */
  controlsEnabled: boolean;
  /** Why the controls are off, or null. */
  controlsProblem: string | null;
  indexes: ListedIndex[];
  changes: IndexChange[];
}

/** The first step of a change. Nothing has run yet. */
export interface PreparedChange {
  engine: DatabaseEngine;
  action: 'create' | 'drop';
  target: string;
  indexName: string;
  command: string;
  /** Pass back unchanged to apply. Valid once, for a short time. */
  confirmationToken: string;
  expiresAt: string;
  warnings: string[];
}

export interface AppliedChange {
  change: IndexChange;
}
