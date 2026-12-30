import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { loadEnv } from '../../src/config/env.js';

const env = loadEnv();
const login = {
  host: env.POSTGRES_HOST,
  port: env.POSTGRES_PORT,
  database: env.POSTGRES_DB,
  user: env.POSTGRES_APP_USER,
  password: env.POSTGRES_APP_PASSWORD,
};
const limits = { maxRows: 10, timeoutMs: 5_000 };

// One connection, so every test inherits whatever the previous one left behind.
let adapter: PostgresAdapter;
beforeAll(() => {
  adapter = new PostgresAdapter({ ...login, poolMax: 1, timeoutMs: env.HEALTH_TIMEOUT_MS });
});
afterAll(() => adapter.close());

const run = (sql: string, options = {}) => adapter.runQuery(sql, { ...limits, ...options });

describe('running queries on a real PostgreSQL', () => {
  it('returns columns and rows', async () => {
    const result = await run('SELECT id, full_name FROM customers ORDER BY id LIMIT 2');
    expect(result.columns).toEqual([
      { name: 'id', type: 'int4' },
      { name: 'full_name', type: 'text' },
    ]);
    expect(result.rows.map(([id]) => id)).toEqual(['1', '2']);
    expect(result.truncated).toBe(false);
  });

  it('reads only the rows asked for from a large table', async () => {
    const result = await run('SELECT * FROM order_items');
    expect(result.rows).toHaveLength(10);
    expect(result.truncated).toBe(true);
  });

  it('is not truncated when the result fits exactly', async () => {
    expect((await run('SELECT generate_series(1, 10)')).truncated).toBe(false);
    expect((await run('SELECT generate_series(1, 11)')).truncated).toBe(true);
  });

  it('keeps both columns when their names are the same', async () => {
    const result = await run('SELECT 1 AS id, 2 AS id');
    expect(result.rows).toEqual([['1', '2']]);
  });

  it('does not change values: dates, big numbers and NULL', async () => {
    const result = await run(`SELECT DATE '2024-03-01', 9007199254740993::bigint, 0.10::numeric, NULL, 'null'`);
    expect(result.rows).toEqual([['2024-03-01', '9007199254740993', '0.10', null, 'null']]);
  });

  it('reports columns for an empty result and runs EXPLAIN', async () => {
    const empty = await run('SELECT id FROM customers WHERE false');
    expect(empty).toMatchObject({ columns: [{ name: 'id' }], rows: [] });
    expect((await run('EXPLAIN SELECT * FROM orders')).rows[0]?.[0]).toContain('Seq Scan on orders');
  });

  it('shows where a syntax error is', async () => {
    await expect(run('SELECT * FORM orders')).rejects.toMatchObject({
      statusCode: 422,
      database: { code: '42601', position: 10 },
    });
  });

  it('stops a slow query at its time limit, and the connection still works', async () => {
    await expect(run('SELECT pg_sleep(20)', { timeoutMs: 200 })).rejects.toMatchObject({
      code: 'QUERY_TIMEOUT',
    });
    expect((await run('SELECT 1')).rows).toEqual([['1']]);
  });
});

describe('every kind of read the engine supports', () => {
  it.each([
    ['WHERE', `SELECT count(*) FROM orders WHERE status = 'pending' AND total_cents > 0`],
    ['ORDER BY', 'SELECT id FROM orders ORDER BY total_cents DESC, id LIMIT 3'],
    ['GROUP BY and HAVING', 'SELECT city, count(*) FROM customers GROUP BY city HAVING count(*) > 10'],
    ['JOIN', 'SELECT o.id, c.email FROM orders o JOIN customers c ON c.id = o.customer_id LIMIT 3'],
    ['LEFT JOIN', 'SELECT c.id FROM customers c LEFT JOIN orders o ON o.customer_id = c.id WHERE o.id IS NULL'],
    ['aggregates', 'SELECT min(total_cents), max(total_cents), avg(total_cents), sum(total_cents) FROM orders'],
    ['a subquery', 'SELECT id FROM orders WHERE total_cents > (SELECT avg(total_cents) * 5 FROM orders)'],
    ['a correlated subquery', 'SELECT id FROM customers c WHERE EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id) LIMIT 3'],
    ['a CTE', 'WITH big AS (SELECT * FROM orders WHERE total_cents > 100000) SELECT status, count(*) FROM big GROUP BY status'],
    ['a recursive CTE', 'WITH RECURSIVE t AS (SELECT id, name FROM categories WHERE parent_id IS NULL UNION ALL SELECT c.id, c.name FROM categories c JOIN t ON t.id = c.parent_id) SELECT * FROM t'],
    ['a window function', 'SELECT id, rank() OVER (ORDER BY total_cents DESC) FROM orders LIMIT 3'],
  ])('%s', async (_name, sql) => {
    expect((await run(sql)).rows.length).toBeGreaterThan(0);
  });

  it('gives an empty result, not an error, when nothing matches', async () => {
    const result = await run('SELECT id, status FROM orders WHERE id = -1');
    expect(result).toMatchObject({ rows: [], truncated: false, truncationReason: null });
    expect(result.columns.map(({ name }) => name)).toEqual(['id', 'status']);
  });
});

describe('limits on what a query can return', () => {
  it('returns exactly maxRows across several portions, in order', async () => {
    const result = await run('SELECT generate_series(1, 5000)', { maxRows: 1_000 });
    expect(result.truncationReason).toBe('row_limit');
    expect(result.rows.map(([value]) => Number(value))).toEqual(Array.from({ length: 1_000 }, (_, i) => i + 1));
  });

  it('stops at the size limit before the row limit', async () => {
    // Each row is close to 20 kB after shortening, so 5 MB is reached well before 1,000 rows.
    const wide = Array.from({ length: 10 }, (_, i) => `repeat('x', 2000) AS c${i}`).join(', ');
    const result = await run(`SELECT ${wide} FROM generate_series(1, 1000)`, { maxRows: 1_000 });
    expect(result.truncationReason).toBe('size_limit');
    expect(result.rows.length).toBeGreaterThan(100);
    expect(result.rows.length).toBeLessThan(300);
  });

  it('survives one enormous value, which once crashed the server', async () => {
    await expect(run(`SELECT repeat('x', 600000000)`, { timeoutMs: 20_000 })).rejects.toMatchObject({
      code: 'RESULT_TOO_LARGE',
    });
    expect((await run('SELECT 1')).rows).toEqual([['1']]);
  });
});

describe('losing the database during a query', () => {
  it('reports 503 and recovers when PostgreSQL ends the connection, which once crashed the server', async () => {
    const admin = new pg.Client({
      ...login,
      user: process.env.POSTGRES_ADMIN_USER,
      password: process.env.POSTGRES_ADMIN_PASSWORD,
    });
    await admin.connect();
    const running = expect(run('SELECT pg_sleep(4)')).rejects.toMatchObject({ statusCode: 503 });
    await vi.waitFor(async () => {
      const { rowCount } = await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE application_name = 'qlens' AND state = 'active' AND query LIKE 'SELECT pg_sleep%'`,
      );
      expect(rowCount).toBe(1);
    });
    await running;
    await admin.end();
    expect((await run('SELECT 1')).rows).toEqual([['1']]);
  });
});

describe('attempts to get past the read-only protection', () => {
  it.each([
    ['DELETE', 'DELETE FROM orders'],
    ['UPDATE', 'UPDATE products SET price_cents = 1'],
    ['DROP', 'DROP TABLE order_items'],
    ['CREATE', 'CREATE TABLE evil (id int)'],
    ['a write inside a CTE', 'WITH gone AS (DELETE FROM orders RETURNING *) SELECT * FROM gone'],
    ['a second statement', 'SELECT 1; DELETE FROM orders'],
    ['ending the transaction first', 'COMMIT; DELETE FROM orders'],
    ['writing to QLens metadata', 'DELETE FROM qlens_meta.dataset_loads'],
    ['reading a server file', `SELECT pg_read_file('/etc/passwd')`],
    ['COPY to the client, which once crashed the server', '/* hidden */ COPY orders TO STDOUT'],
    ['COPY from the client', 'COPY orders FROM STDIN'],
    ["ending QLens's own connections", 'SELECT pg_terminate_backend(pid) FROM pg_stat_activity'],
    ['becoming the administrator', 'SET ROLE qlens_admin'],
  ])('rejects %s', async (_name, sql) => {
    await expect(run(sql)).rejects.toMatchObject({ statusCode: 422 });
  });

  it('leaves the data as it was', async () => {
    const { rows } = await run('SELECT count(*), max(id) FROM orders');
    // Order IDs run from 1 without gaps, so a deleted order would make these differ.
    expect(rows[0]?.[0]).toBe(rows[0]?.[1]);
  });

  it('does not let one query change settings for the next', async () => {
    await run('SET statement_timeout = 0');
    await run(`SELECT set_config('search_path', 'nowhere', false)`);
    await run('COMMIT');
    expect((await run('SHOW search_path')).rows).toEqual([['shop,public']]);
    await expect(run('SELECT pg_sleep(20)', { timeoutMs: 200 })).rejects.toMatchObject({
      code: 'QUERY_TIMEOUT',
    });
  });

  it('releases session locks, which ROLLBACK alone would not', async () => {
    await run('SELECT pg_advisory_lock(42)');
    const other = new pg.Client(login);
    await other.connect();
    const { rows } = await other.query('SELECT pg_try_advisory_lock(42) AS free');
    await other.end();
    expect(rows).toEqual([{ free: true }]);
  });
});

describe('reading the schema of a real PostgreSQL', () => {
  it('lists the six tables of the demo dataset, and none of the metadata', async () => {
    const tables = await adapter.listTables(false);
    expect(tables.map(({ reference }) => reference)).toEqual([
      'categories', 'customers', 'order_items', 'orders', 'payments', 'products',
    ]);
  });

  it('describes types, keys and indexes', async () => {
    const tables = await adapter.listTables(false);
    const items = tables.find(({ name }) => name === 'order_items');
    expect(items).toMatchObject({
      schema: 'shop',
      primaryKey: ['order_id', 'product_id'],
      foreignKeys: [
        { columns: ['order_id'], referencedTable: 'orders', referencedColumns: ['id'], onDelete: 'cascade' },
        { columns: ['product_id'], referencedTable: 'products', referencedColumns: ['id'], onDelete: 'no action' },
      ],
      indexes: [{ name: 'order_items_pkey', unique: true, primary: true }],
    });
    const payments = tables.find(({ name }) => name === 'payments');
    expect(payments?.columns.at(-1)).toEqual({
      name: 'paid_at',
      type: 'timestamp with time zone',
      nullable: true,
    });
  });

  it('keeps estimated and exact counts apart', async () => {
    const [estimated] = await adapter.listTables(false);
    expect(estimated?.rowCount.exact).toBeNull();

    for (const { reference, rowCount } of await adapter.listTables(true)) {
      const counted = await run(`SELECT count(*) FROM ${reference}`);
      expect(rowCount.exact).toBe(Number(counted.rows[0]?.[0]));
      // ANALYZE ran after seeding, so the estimate must be close.
      expect(Math.abs((rowCount.estimated ?? 0) - (rowCount.exact ?? 0))).toBeLessThan((rowCount.exact ?? 0) * 0.1 + 1);
    }
  });

  it('cannot reach QLens metadata from a query', async () => {
    await expect(run('SELECT * FROM qlens_meta.query_history')).rejects.toMatchObject({
      database: { code: '42501' },
    });
  });
});
