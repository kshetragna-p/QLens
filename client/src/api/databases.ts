import type { AdviceResult, AppliedChange, IndexColumnSpec, IndexOverview, PreparedChange } from '../types/advisor';
import type { DatabaseEngine } from '../types/engine';
import type { SupportedOperations } from '../types/operations';
import type { PlanMode, PlanResult } from '../types/plan';
import type { DatabaseErrorDetail, QueryExecution, QueryLimits, QueryResult } from '../types/query';
import type { DatabaseSchema } from '../types/schema';

/** A failure with a message that can be shown to the user as it is. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** Present when the database itself rejected the query. */
    readonly database?: DatabaseErrorDetail,
    /** Present when the server accepted the query, even though it then failed. */
    readonly execution?: QueryExecution,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function fetchSchema(
  engine: DatabaseEngine,
  counts: 'estimated' | 'exact',
  signal: AbortSignal,
): Promise<DatabaseSchema> {
  return send<DatabaseSchema>(`/api/databases/${engine}/schema?counts=${counts}`, { signal });
}

export function fetchOperations(engine: DatabaseEngine, signal: AbortSignal): Promise<SupportedOperations> {
  return send<SupportedOperations>(`/api/databases/${engine}/operations`, { signal });
}

export function runQuery(
  engine: DatabaseEngine,
  query: string,
  limits: Partial<QueryLimits>,
): Promise<QueryResult> {
  return send<QueryResult>(`/api/databases/${engine}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, ...limits }),
  });
}

/** estimated does not run the query. actual runs it, as EXPLAIN ANALYZE or executionStats. */
export function explainQuery(engine: DatabaseEngine, query: string, mode: PlanMode): Promise<PlanResult> {
  return send<PlanResult>(`/api/databases/${engine}/explain`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, mode }),
  });
}

/** Explains the query and applies the index rules to its plan. actual runs the query. */
export function adviseQuery(engine: DatabaseEngine, query: string, mode: PlanMode): Promise<AdviceResult> {
  return post<AdviceResult>(`/api/databases/${engine}/advise`, { query, mode });
}

export function fetchIndexOverview(engine: DatabaseEngine, signal?: AbortSignal): Promise<IndexOverview> {
  return send<IndexOverview>(`/api/indexes/${engine}`, signal ? { signal } : {});
}

export type IndexChangeRequest =
  | { action: 'create'; target: string; columns: IndexColumnSpec[] }
  | { action: 'drop'; target: string; indexName: string };

/** Step one: the server checks the request and returns the exact command. Nothing runs. */
export function prepareIndexChange(engine: DatabaseEngine, request: IndexChangeRequest): Promise<PreparedChange> {
  return post<PreparedChange>(`/api/indexes/${engine}/prepare`, request);
}

/** Step two, after the user confirmed: runs the prepared command. */
export function applyIndexChange(engine: DatabaseEngine, confirmationToken: string): Promise<AppliedChange> {
  return post<AppliedChange>(`/api/indexes/${engine}/apply`, { confirmationToken });
}

export function post<T>(path: string, body: unknown): Promise<T> {
  return send<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

interface ErrorReply {
  error: {
    code: string;
    message: string;
    details?: { path: string; message: string }[];
    database?: DatabaseErrorDetail;
    execution?: QueryExecution;
  };
}

export async function send<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(url, init);
    body = await response.json();
  } catch {
    // Either no connection, or the reply was not JSON: the Vite proxy answering for a
    // server that is not running.
    throw new ApiError('SERVER_UNREACHABLE', 'The QLens server is not responding. Start it with npm run dev.');
  }
  if (response.ok) return body as T;

  const { error } = body as ErrorReply;
  const details = error.details?.map(({ path, message }) => (path ? `${path}: ${message}` : message));
  throw new ApiError(error.code, [error.message, ...(details ?? [])].join(' '), error.database, error.execution);
}
