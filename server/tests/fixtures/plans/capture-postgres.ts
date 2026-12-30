// Captures real PostgreSQL plans as test fixtures. Usage, from server/:
//   npx tsx tests/fixtures/plans/capture-postgres.ts small     (after npm run db:seed)
//   npx tsx tests/fixtures/plans/capture-postgres.ts large     (after npm run db:seed large)
// Every fixture records the query, settings, dataset and server version it came from.
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { loadEnv } from '../../../src/config/env.js';

interface Case {
  name: string;
  dataset: 'small' | 'large';
  description: string;
  analyze: boolean;
  sql: string;
  /** Run inside the transaction first, for example to create an index or lower work_mem. */
  setup?: string[];
}

const CASES: Case[] = [
  {
    name: 'seq-scan-selective',
    dataset: 'small',
    description: 'Sequential scan that keeps very few rows',
    analyze: true,
    sql: 'SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42',
  },
  {
    name: 'index-scan',
    dataset: 'small',
    description: 'The same query once an index exists',
    analyze: true,
    setup: ['CREATE INDEX fixture_customer_idx ON orders (customer_id)'],
    sql: 'SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42',
  },
  {
    name: 'hash-join-aggregate',
    dataset: 'small',
    description: 'Joins of four tables with hash joins, grouped and sorted',
    analyze: true,
    sql: `SELECT parent.name AS category, count(DISTINCT i.order_id) AS orders, sum(i.quantity * i.unit_price_cents) AS cents
FROM order_items i JOIN products p ON p.id = i.product_id JOIN categories c ON c.id = p.category_id
JOIN categories parent ON parent.id = c.parent_id GROUP BY parent.name ORDER BY cents DESC`,
  },
  {
    name: 'nested-loop-index',
    dataset: 'small',
    description: 'Nested loop whose inner index scan runs once per outer row',
    analyze: true,
    setup: ['CREATE INDEX fixture_product_idx ON order_items (product_id)'],
    sql: `SELECT o.id, o.ordered_at, i.quantity FROM products p JOIN order_items i ON i.product_id = p.id
JOIN orders o ON o.id = i.order_id WHERE p.id = 321`,
  },
  {
    name: 'never-executed',
    dataset: 'small',
    description: 'A join whose inner side never runs, because the outer side finds nothing',
    analyze: true,
    sql: 'SELECT o.id, c.email FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = -1',
  },
  {
    name: 'initplan',
    dataset: 'small',
    description: 'An uncorrelated subquery, computed once as an InitPlan',
    analyze: true,
    sql: 'SELECT id FROM orders WHERE total_cents > (SELECT avg(total_cents) * 5 FROM orders)',
  },
  {
    name: 'subplan-repeated',
    dataset: 'small',
    description: 'A correlated subquery that scans orders once for each of 50 customers',
    analyze: true,
    sql: `SELECT c.id, (SELECT count(*) FROM orders o WHERE o.customer_id = c.id) AS orders
FROM customers c ORDER BY c.id LIMIT 50`,
  },
  {
    name: 'cte-materialized',
    dataset: 'small',
    description: 'A materialized CTE read by two subqueries',
    analyze: true,
    sql: `WITH big AS MATERIALIZED (SELECT * FROM orders WHERE total_cents > 100000)
SELECT (SELECT count(*) FROM big) AS orders, (SELECT max(total_cents) FROM big) AS largest`,
  },
  {
    name: 'sort-top-n',
    dataset: 'small',
    description: 'ORDER BY with LIMIT, sorted with a top-N heapsort in memory',
    analyze: true,
    sql: 'SELECT id, customer_id, total_cents FROM orders ORDER BY total_cents DESC LIMIT 20',
  },
  {
    name: 'sort-disk',
    dataset: 'small',
    description: 'A full sort that does not fit in a very small work_mem and spills to disk',
    analyze: true,
    setup: [`SET LOCAL work_mem = '64kB'`],
    sql: 'SELECT id, total_cents FROM orders ORDER BY total_cents DESC',
  },
  {
    name: 'hash-batches',
    dataset: 'small',
    description: 'A hash join whose hash table is split into batches by a small work_mem',
    analyze: true,
    setup: [`SET LOCAL work_mem = '64kB'`],
    sql: 'SELECT o.id, c.email FROM orders o JOIN customers c ON c.id = o.customer_id',
  },
  {
    name: 'estimated-join',
    dataset: 'small',
    description: 'Estimated plan only, without running the query',
    analyze: false,
    sql: `SELECT o.id, o.ordered_at, p.name, i.quantity FROM orders o JOIN order_items i ON i.order_id = o.id
JOIN products p ON p.id = i.product_id WHERE o.customer_id = 42 ORDER BY o.ordered_at DESC`,
  },
  {
    name: 'anti-join',
    dataset: 'small',
    description: 'NOT EXISTS, planned as an anti join',
    analyze: true,
    sql: 'SELECT count(*) FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id)',
  },
  {
    name: 'parallel-aggregate',
    dataset: 'large',
    description: 'Parallel workers each aggregate part of the table, then the leader combines them',
    analyze: true,
    sql: 'SELECT status, count(*) FROM orders GROUP BY status',
  },
  {
    name: 'parallel-seq-scan-selective',
    dataset: 'large',
    description: 'Parallel sequential scan that keeps very few rows',
    analyze: true,
    sql: 'SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42',
  },
  {
    name: 'misestimate',
    dataset: 'large',
    description: 'Two correlated conditions: pending orders are all recent, which the planner cannot know',
    analyze: true,
    sql: `SELECT id FROM orders WHERE status = 'pending' AND ordered_at < '2025-06-01'`,
  },
];

const dataset = process.argv[2];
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
const { rows: versionRows } = await client.query<{ server_version: string }>('SHOW server_version');
const version = versionRows[0]?.server_version.split(' ')[0];

for (const testCase of CASES.filter((item) => item.dataset === dataset)) {
  await client.query('BEGIN');
  for (const statement of testCase.setup ?? []) await client.query(statement);
  const options = testCase.analyze ? 'ANALYZE, BUFFERS, SETTINGS, FORMAT JSON' : 'SETTINGS, FORMAT JSON';
  const { rows } = await client.query<{ 'QUERY PLAN': unknown }>(`EXPLAIN (${options}) ${testCase.sql}`);
  await client.query('ROLLBACK');

  const { name, ...rest } = testCase;
  const fixture = { ...rest, mode: testCase.analyze ? 'actual' : 'estimated', postgresVersion: version, plan: rows[0]?.['QUERY PLAN'] };
  writeFileSync(new URL(`postgres/${name}.json`, import.meta.url), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`captured ${name}`);
}
await client.end();
