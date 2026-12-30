import { performance } from 'node:perf_hooks';
import type pg from 'pg';
import type { PlanMode } from '../../types/plan.js';
import { withReadOnlySession } from './read-only-session.js';

/**
 * ANALYZE runs the query and measures it. BUFFERS adds block counts, and SETTINGS lists
 * planner settings that differ from the default. VERBOSE is left out: it adds every output
 * column, which buries the plan.
 */
const OPTIONS: Record<PlanMode, string> = {
  estimated: 'SETTINGS, FORMAT JSON',
  actual: 'ANALYZE, BUFFERS, SETTINGS, FORMAT JSON',
};

export function explainPrefix(mode: PlanMode): string {
  return `EXPLAIN (${OPTIONS[mode]}) `;
}

/**
 * Asks PostgreSQL for the plan of a SELECT that has already been checked. EXPLAIN ANALYZE
 * really executes the query, so it runs in the same read-only session as any other query.
 * The rows are discarded inside PostgreSQL and never sent.
 */
export function explainPostgresQuery(pool: pg.Pool, sql: string, mode: PlanMode, timeoutMs: number) {
  const prefix = explainPrefix(mode);
  return withReadOnlySession(pool, timeoutMs, async (client) => {
    const startedAt = performance.now();
    try {
      // json is parsed by the driver, unlike user query values, which stay as text.
      const { rows } = await client.query<[unknown]>({ text: prefix + sql, rowMode: 'array' });
      return { raw: rows[0]?.[0], durationMs: performance.now() - startedAt };
    } catch (error) {
      throw shiftPosition(error, prefix.length);
    }
  });
}

export interface PostgresMeasurement {
  executionTimeMs: number;
  planningTimeMs: number | null;
  sharedHit: number | null;
  sharedRead: number | null;
}

/**
 * One benchmark run: EXPLAIN ANALYZE with TIMING OFF. PostgreSQL still executes the query
 * completely and reports its Execution Time, but does not read the clock around every row
 * of every step, which is most of what EXPLAIN ANALYZE adds to the time. The query is
 * checked by the caller, like any other.
 */
export function measurePostgresQuery(pool: pg.Pool, sql: string, timeoutMs: number): Promise<PostgresMeasurement> {
  return withReadOnlySession(pool, timeoutMs, async (client) => {
    const { rows } = await client.query<[unknown]>({ text: `EXPLAIN (ANALYZE, TIMING OFF, BUFFERS, FORMAT JSON) ${sql}`, rowMode: 'array' });
    const output = (rows[0]?.[0] as Record<string, unknown>[] | undefined)?.[0] ?? {};
    const plan = (output.Plan ?? {}) as Record<string, unknown>;
    const number = (value: unknown) => (typeof value === 'number' ? value : null);
    const executionTimeMs = number(output['Execution Time']);
    if (executionTimeMs === null) throw new Error('PostgreSQL did not report an execution time');
    return {
      executionTimeMs,
      planningTimeMs: number(output['Planning Time']),
      sharedHit: number(plan['Shared Hit Blocks']),
      sharedRead: number(plan['Shared Read Blocks']),
    };
  });
}

/** Error positions count from the start of the text PostgreSQL saw, which includes EXPLAIN. */
function shiftPosition(error: unknown, offset: number): unknown {
  const position = (error as { position?: unknown }).position;
  if (typeof position !== 'string') return error;
  const shifted = Number(position) - offset;
  Object.assign(error as object, { position: shifted > 0 ? String(shifted) : undefined });
  return error;
}

