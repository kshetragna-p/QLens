// Captures real plans and catalog metadata for the advisor's unit tests. Usage, from server/,
// after npm run db:seed (small):
//   npx tsx tests/fixtures/advisor/capture-postgres.ts
// Each case runs in a transaction that is rolled back, so indexes and settings from its
// setup are gone afterwards. The metadata is read inside the same transaction, so it
// includes those indexes.
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { POSTGRES_SCENARIOS } from '../../../../database/postgres/scenarios.js';
import { readPostgresTables } from '../../../src/adapters/postgres/schema-reader.js';
import { loadEnv } from '../../../src/config/env.js';

interface Case {
  name: string;
  description: string;
  sql: string;
  setup?: string[];
}

const CASES: Case[] = [
  ...POSTGRES_SCENARIOS.map(({ id, title, query }) => ({ name: `scenario-${id}`, description: title, sql: query })),
  {
    name: 'extend-index',
    description: 'An index on ordered_at finds rows, and a filter on status throws most away',
    setup: ['CREATE INDEX fixture_ordered_at_idx ON orders (ordered_at)', 'SET LOCAL enable_seqscan = off'],
    sql: "SELECT id FROM orders WHERE ordered_at >= '2025-01-01' AND status = 'pending'",
  },
  {
    name: 'covered-unused',
    description: 'An index exists, but the value is common, so PostgreSQL does not use it',
    setup: ['CREATE INDEX fixture_status_idx ON orders (status)'],
    sql: "SELECT id FROM orders WHERE status = 'delivered'",
  },
  {
    name: 'covered-used',
    description: 'The selective filter once its index exists',
    setup: ['CREATE INDEX fixture_customer_idx ON orders (customer_id)'],
    sql: 'SELECT id FROM orders WHERE customer_id = 42',
  },
  {
    name: 'prefix-index',
    description: 'An index on customer_id exists, and the query also sorts by ordered_at',
    setup: ['CREATE INDEX fixture_customer_idx ON orders (customer_id)'],
    sql: 'SELECT id FROM orders WHERE customer_id = 1 AND ordered_at >= \'2024-06-01\' AND status = \'delivered\' ORDER BY ordered_at LIMIT 5',
  },
  {
    name: 'nested-loop-repeated',
    description: 'Without hash or merge joins, the inner side of a nested loop scans orders once per customer',
    setup: ['SET LOCAL enable_hashjoin = off', 'SET LOCAL enable_mergejoin = off', 'SET LOCAL enable_material = off'],
    sql: 'SELECT c.email, o.id FROM customers c JOIN orders o ON o.customer_id = c.id WHERE c.id <= 5',
  },
  {
    name: 'hash-join-selective',
    description: 'One product found by its SKU, joined to all order items',
    sql: "SELECT i.order_id, i.quantity FROM products p JOIN order_items i ON i.product_id = p.id WHERE p.sku = (SELECT sku FROM products WHERE id = 321)",
  },
  {
    name: 'sort-no-limit',
    description: 'Sorting all orders, with no LIMIT',
    sql: 'SELECT id, total_cents FROM orders ORDER BY total_cents DESC',
  },
  {
    name: 'not-indexable',
    description: 'A function on the column hides it from a plain index',
    sql: "SELECT id FROM customers WHERE lower(email) = 'nobody@example.com'",
  },
];

const env = loadEnv();
const client = new pg.Client({
  host: env.POSTGRES_HOST,
  port: env.POSTGRES_PORT,
  database: env.POSTGRES_DB,
  user: process.env.POSTGRES_ADMIN_USER,
  password: process.env.POSTGRES_ADMIN_PASSWORD,
  options: '-c search_path=shop,public',
});
await client.connect();
const { rows: version } = await client.query<{ server_version: string }>('SHOW server_version');

const cases = [];
for (const item of CASES) {
  await client.query('BEGIN');
  try {
    for (const statement of item.setup ?? []) await client.query(statement);
    const tables = (await readPostgresTables(client, { timeoutMs: 10_000, countExactly: false })).filter(({ schema }) => schema === 'shop');
    const plans: Record<string, unknown> = {};
    for (const [mode, options] of [['actual', 'ANALYZE, BUFFERS, SETTINGS'], ['estimated', 'SETTINGS']] as const) {
      const { rows } = await client.query<[unknown]>({ text: `EXPLAIN (${options}, FORMAT JSON) ${item.sql}`, rowMode: 'array' });
      plans[mode] = rows[0]?.[0];
    }
    cases.push({ ...item, tables, plans });
  } finally {
    await client.query('ROLLBACK');
  }
}
await client.end();

const output = new URL('postgres-cases.json', import.meta.url);
writeFileSync(output, `${JSON.stringify({ postgresVersion: version[0]?.server_version.split(' ')[0], dataset: 'small', cases }, null, 1)}\n`);
console.log(`Wrote ${cases.length} cases to ${output.pathname}`);
