// The query history API contract. client/src/types/history.ts mirrors this file.
import type { DatabaseEngine } from './engine.js';
import type { PlanMode } from './plan.js';

/** What the user asked for: run, explain, analyze (advise) or benchmark the query. */
export type HistoryAction = 'run' | 'explain' | 'advise' | 'benchmark';

export type HistoryStatus = 'succeeded' | 'failed' | 'cancelled';

/**
 * Numbers read from the response. Which ones exist depends on the action and the database:
 * a plan has planning and execution time and buffers, a benchmark its statistics.
 */
export interface HistoryMetrics {
  planningTimeMs?: number | null;
  executionTimeMs?: number | null;
  totalCost?: number | null;
  estimatedRows?: number | null;
  actualRows?: number | null;
  sharedHit?: number | null;
  sharedRead?: number | null;
  docsExamined?: number | null;
  keysExamined?: number | null;
  nReturned?: number | null;
  steps?: number;
  warnings?: number;
  recommendations?: number;
  medianMs?: number;
  p95Ms?: number;
  meanMs?: number;
  minMs?: number;
  maxMs?: number;
  measuredRuns?: number;
  warmupRuns?: number;
}

export interface HistoryEntry {
  /** The query ID from the response, or a new one when the request failed before it had one. */
  id: string;
  engine: DatabaseEngine;
  action: HistoryAction;
  /** For explain and advise. */
  mode: PlanMode | null;
  query: string;
  status: HistoryStatus;
  /** When the request arrived. */
  at: string;
  /**
   * The headline duration, and what measured it. application: QLens's clock around the
   * request. database: the time the database reported. For a benchmark, the median of its
   * measured runs, in the benchmark's own kind of time.
   */
  durationMs: number | null;
  durationMeasurement: 'application' | 'database' | null;
  /** Reported by the database: measured plans only. */
  databaseDurationMs: number | null;
  /** Rows or documents returned by a run. The rows themselves are never stored. */
  rowCount: number | null;
  truncated: boolean;
  metrics: HistoryMetrics;
  error: { code: string; message: string } | null;
  /** Whether the plan of this explain or analysis was kept. GET /api/history/:id/plan returns it. */
  hasPlan: boolean;
  /** The benchmark this entry records. GET /api/benchmarks/:id returns it. */
  benchmarkId: string | null;
}

export interface HistoryFilter {
  engine?: DatabaseEngine;
  action?: HistoryAction;
  status?: HistoryStatus;
  /** Case-insensitive text in the query. */
  search?: string;
  limit: number;
  offset: number;
}

/** GET /api/history */
export interface HistoryPage {
  entries: HistoryEntry[];
  /** Entries matching the filter, on every page. */
  total: number;
  limit: number;
  offset: number;
  /** postgres: kept in qlens_meta across restarts. memory: lost when the server stops. */
  storage: 'postgres' | 'memory';
  /** The most entries kept. Older ones are deleted. */
  retention: number;
}

export interface SavedQuery {
  id: number;
  name: string;
  engine: DatabaseEngine;
  query: string;
  createdAt: string;
}
