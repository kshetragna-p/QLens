// The benchmark API contract. client/src/types/benchmark.ts mirrors this file.
import type { DatabaseEngine } from './engine.js';
import type { ExecutionPlan } from './plan.js';

/**
 * What a run's duration measures. The two are never mixed in one benchmark, and only
 * benchmarks of the same kind can be compared.
 * - database: the time the database reports for executing the query. PostgreSQL: Execution
 *   Time from EXPLAIN (ANALYZE, TIMING OFF). MongoDB: executionTimeMillis from explain.
 * - application: the time QLens observes from sending the query until every row arrived.
 */
export type Measurement = 'database' | 'application';

export type DatasetSize = 'small' | 'medium' | 'large';

export interface BenchmarkConfig {
  engine: DatabaseEngine;
  query: string;
  measurement: Measurement;
  warmupRuns: number;
  measuredRuns: number;
  /** Limit for each run. */
  timeoutMs: number;
  /** The dataset the benchmark expects. It is checked, never loaded: loading is npm run db:seed. */
  dataset: DatasetSize;
  /** Groups related benchmarks, such as the before and after of a Demo Lab experiment. */
  tag?: string;
}

export interface Run {
  /** 1-based, counted separately for warm-up and measured runs. */
  number: number;
  phase: 'warmup' | 'measured';
  durationMs: number;
  startedAt: string;
  /** PostgreSQL database time only: planning, which Execution Time does not include. */
  planningTimeMs: number | null;
  /** PostgreSQL database time only: shared buffer hits and reads in this run. */
  sharedHit: number | null;
  sharedRead: number | null;
}

export interface Statistics {
  count: number;
  minMs: number;
  maxMs: number;
  meanMs: number;
  medianMs: number;
  standardDeviationMs: number | null;
  coefficientOfVariation: number | null;
  p95Ms: number;
}

export interface IndexSnapshot {
  target: string;
  name: string;
  definition: string;
}

/** What else read or examined, from the plan of the profiling run. */
export interface WorkDone {
  /** PostgreSQL: rows read by table scans, kept plus removed by filters. */
  rowsRead: number | null;
  docsExamined: number | null;
  keysExamined: number | null;
  sharedHit: number | null;
  sharedRead: number | null;
}

export interface ResultFingerprint {
  rowCount: number;
  /** Column names for PostgreSQL, null for MongoDB. */
  columns: string[] | null;
  /** SHA-256 of the rows in the order returned. */
  orderedHash: string;
  /** SHA-256 of the rows sorted, so that order does not matter. */
  unorderedHash: string;
  /** True if the result was too large to fingerprint completely. Then nothing can be concluded. */
  truncated: boolean;
}

export type BenchmarkStatus = 'running' | 'done' | 'failed' | 'cancelled';

export interface Benchmark {
  id: string;
  status: BenchmarkStatus;
  progress: { phase: 'checking' | 'profiling' | 'warmup' | 'measuring' | 'fingerprinting' | 'finished'; completed: number; total: number };
  error: { code: string; message: string } | null;
  config: BenchmarkConfig;
  environment: {
    databaseVersion: string | null;
    /** The dataset found, from the number of orders. */
    dataset: { size: DatasetSize | 'custom'; orders: number } | null;
    /** Indexes on the tables or collections the plan reads, when the benchmark started. */
    indexes: IndexSnapshot[];
    startedAt: string;
    finishedAt: string | null;
  };
  /** The smallest step the duration can change by: 0.001 ms or, for MongoDB database time, 1 ms. */
  resolutionMs: number;
  /** The plan from one EXPLAIN ANALYZE or executionStats run before the warm-ups. */
  plan: ExecutionPlan | null;
  work: WorkDone | null;
  runs: Run[];
  /** Over measured runs only. */
  statistics: Statistics | null;
  fingerprint: ResultFingerprint | null;
}

export type Equivalence =
  | { status: 'identical'; detail: string }
  | { status: 'same-rows-different-order'; detail: string }
  | { status: 'different'; detail: string }
  | { status: 'unverified'; detail: string };

export interface Comparison {
  beforeId: string;
  afterId: string;
  measurement: Measurement;
  queryChanged: boolean;
  medianBeforeMs: number;
  medianAfterMs: number;
  /** after - before. Negative means faster. */
  differenceMs: number;
  /** (after - before) / before x 100. Null when before is 0. */
  percentChange: number | null;
  /** before / after. Null when after is 0. */
  speedup: number | null;
  verdict: 'faster' | 'slower' | 'no clear difference' | 'below resolution';
  significance: { test: 'Mann-Whitney U'; u: number; z: number; pValue: number; alpha: number };
  notes: string[];
  plan: { removed: string[]; added: string[]; unchanged: string[] };
  work: { before: WorkDone | null; after: WorkDone | null };
  indexes: { added: IndexSnapshot[]; removed: IndexSnapshot[] };
  equivalence: Equivalence;
}

interface Range {
  min: number;
  max: number;
  default: number;
}

/** GET /api/benchmarks/limits */
export interface BenchmarkLimits {
  warmupRuns: Range;
  measuredRuns: Range;
  timeoutMs: Range;
  totalMs: number;
  resultRows: number;
  kept: number;
}
