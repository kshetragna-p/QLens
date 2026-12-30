import { performance } from 'node:perf_hooks';
import pg from 'pg';
import Cursor from 'pg-cursor';
import type { AdapterResult, PostgresRows, QueryLimits } from '../../types/query.js';
import { QueryRejectedError } from '../../utils/app-error.js';
import { BoundedResult } from '../../utils/bounded-result.js';
import { clip } from '../../utils/clip.js';
import { withReadOnlySession } from './read-only-session.js';

/** Rows are read in portions, so that a large result can be stopped part of the way. */
const BATCH_ROWS = 200;

// OID to type name, for example 23 to "int4". Types created by a user are not in this list.
const TYPE_NAMES = new Map(
  Object.entries(pg.types.builtins).map(([name, oid]) => [Number(oid), name.toLowerCase()]),
);

// Keep the text PostgreSQL sent. The default parsers would turn a date into a JavaScript
// Date at local midnight, which shows as the previous day once converted to UTC in India.
const RAW_TEXT = { getTypeParser: () => (value: string) => clip(value) };

/** Runs one statement typed by a user and reads at most `maxRows` rows. */
export function runPostgresQuery(
  pool: pg.Pool,
  sql: string,
  limits: QueryLimits,
): Promise<AdapterResult<PostgresRows>> {
  return withReadOnlySession(pool, limits.timeoutMs, (client) => readRows(client, sql, limits.maxRows));
}

/**
 * COPY uses separate messages that pg-cursor does not handle. The driver would call a method
 * that is not there, outside any try/catch, and end the whole server process.
 */
class RowCursor extends Cursor<(string | null)[]> {
  usedCopy = false;

  handleCopyData(): void {
    this.usedCopy = true;
  }

  handleCopyInResponse(connection: { sendCopyFail(reason: string): void }): void {
    this.usedCopy = true;
    connection.sendCopyFail('COPY is not supported');
  }
}

async function readRows(
  client: pg.PoolClient,
  sql: string,
  maxRows: number,
): Promise<AdapterResult<PostgresRows>> {
  // A cursor stops after the rows we ask for. Adding LIMIT to the SQL instead would change
  // the plan, and QLens must measure the query the user wrote.
  const cursor = new RowCursor(sql, [], { rowMode: 'array', types: RAW_TEXT });
  const result = new BoundedResult<(string | null)[]>(maxRows);
  let fields: pg.FieldDef[];

  const startedAt = performance.now();
  client.query(cursor);
  for (;;) {
    // One row more than allowed tells us whether the result was cut short.
    const wanted = Math.min(BATCH_ROWS, maxRows + 1 - result.items.length);
    const batch = await readCursor(cursor, wanted);
    fields = batch.fields;
    const full = !batch.rows.every((row) => result.add(row));
    if (full || batch.rows.length < wanted) break;
  }
  const durationMs = performance.now() - startedAt;
  await cursor.close();
  if (cursor.usedCopy) {
    throw new QueryRejectedError('COPY is not supported here. Use SELECT instead.', { code: 'COPY' });
  }

  return {
    engine: 'postgres',
    durationMs,
    truncated: result.truncated,
    truncationReason: result.truncationReason,
    columns: fields.map((field) => ({
      name: field.name,
      type: TYPE_NAMES.get(field.dataTypeID) ?? `type ${field.dataTypeID}`,
    })),
    rows: result.items,
  };
}

/** The promise form of read() leaves out the column list, so this uses the callback form. */
function readCursor(cursor: Cursor<(string | null)[]>, count: number) {
  return new Promise<{ rows: (string | null)[][]; fields: pg.FieldDef[] }>((resolve, reject) => {
    cursor.read(count, (error, rows, result) => {
      if (error) reject(error);
      else resolve({ rows, fields: result.fields });
    });
  });
}
