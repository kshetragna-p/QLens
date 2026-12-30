// The query API contract. client/src/types/query.ts mirrors this file.
import type { DatabaseEngine } from './engine.js';

export interface QueryLimits {
  /** The most rows or documents to return. The rest stay on the server. */
  maxRows: number;
  timeoutMs: number;
}

/** row_limit: maxRows was reached. size_limit: the result grew too large first. */
export type TruncationReason = 'row_limit' | 'size_limit';

/** Identifies one execution. Sent with results and with errors. */
export interface QueryExecution {
  queryId: string;
  engine: DatabaseEngine;
  executedAt: string;
  /**
   * Measured by QLens, not by the database. After success it runs from sending the query
   * until the returned rows arrived, so it includes the driver and the network. When a
   * result is truncated the database may have stopped early. After an error it runs until
   * the error.
   */
  applicationDurationMs: number;
  /**
   * The execution time reported by the database itself. Neither database sends it with an
   * ordinary result, only when asked to explain a query, so it is null here. It is never
   * filled in with an estimate.
   */
  databaseDurationMs: number | null;
}

interface ResultSummary {
  rowCount: number;
  /** True if more rows exist than were returned. */
  truncated: boolean;
  truncationReason: TruncationReason | null;
}

export interface PostgresRows {
  engine: 'postgres';
  columns: { name: string; type: string }[];
  /** Values exactly as PostgreSQL prints them. null is SQL NULL, not the text "null". */
  rows: (string | null)[][];
}

export interface MongoDocuments {
  engine: 'mongodb';
  /** Extended JSON, which keeps types plain JSON lacks, such as { "$date": "..." }. */
  documents: Record<string, unknown>[];
}

export type QueryResult = QueryExecution & ResultSummary & (PostgresRows | MongoDocuments);

/** What an adapter returns. QueryService adds the identity of the execution. */
export type AdapterResult<T> = T & {
  durationMs: number;
  truncated: boolean;
  truncationReason: TruncationReason | null;
};

/** What the database said about a query it rejected. */
export interface DatabaseErrorDetail {
  code: string;
  /** Position in the query text, counted in characters from 1. PostgreSQL only. */
  position?: number;
  hint?: string;
}
