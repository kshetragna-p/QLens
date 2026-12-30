import type pg from 'pg';
import { QueryTimeoutError } from '../../utils/app-error.js';
import { toQueryError } from './postgres-errors.js';

/** Extra time for the server's own timeout to act before this process gives up on it. */
const GRACE_MS = 1_000;

/**
 * Lends `work` a connection inside a read-only transaction with a time limit, and makes the
 * connection safe for the next user afterwards. Every user query and every EXPLAIN runs here.
 *
 * Four independent guards, so that no single mistake is enough to cause damage:
 *   1. The role has SELECT rights only.
 *   2. The transaction is READ ONLY and always rolled back.
 *   3. The extended protocol accepts one statement, so "SELECT 1; DROP ..." is an error.
 *   4. statement_timeout stops the query inside PostgreSQL.
 */
export async function withReadOnlySession<T>(
  pool: pg.Pool,
  timeoutMs: number,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  let client: pg.PoolClient;
  try {
    client = await pool.connect();
  } catch (error) {
    throw toQueryError(error, timeoutMs);
  }

  // If PostgreSQL itself stops replying, its timeout cannot help. Destroying the
  // connection makes the pending read fail, so the request ends and the pool slot is freed.
  let released = false;
  // While a connection is in use the pool does not listen for its errors. Without this
  // listener, PostgreSQL restarting during a query would end the whole server process.
  // The query itself fails too, and that is where the error is reported.
  const ignoreError = () => undefined;
  client.on('error', ignoreError);
  const release = (destroy: boolean) => {
    if (released) return;
    released = true;
    client.release(destroy);
    // A destroyed connection can still emit errors, so it keeps the listener.
    if (!destroy) client.off('error', ignoreError);
  };
  let unresponsive = false;
  const watchdog = setTimeout(() => {
    unresponsive = true;
    release(true);
  }, timeoutMs + GRACE_MS);

  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    await client.query(`SELECT /* qlens:session */ set_config('statement_timeout', $1, true)`, [`${timeoutMs}ms`]);
    return await work(client);
  } catch (error) {
    throw unresponsive ? new QueryTimeoutError(timeoutMs) : toQueryError(error, timeoutMs);
  } finally {
    const clean = !unresponsive && (await resetSession(client));
    clearTimeout(watchdog);
    release(!clean);
  }
}

/**
 * Makes the connection safe for the next user. ROLLBACK undoes settings changed in the
 * transaction. DISCARD ALL clears what survives it, such as session advisory locks.
 */
async function resetSession(client: pg.PoolClient): Promise<boolean> {
  try {
    await client.query('ROLLBACK');
    await client.query('DISCARD ALL');
    return true;
  } catch {
    return false;
  }
}
