import { describe, expect, it } from 'vitest';
import { analyzePostgresQuery } from '../../src/advisor/postgres-query-analysis.js';
import { postgresCase } from '../helpers/advisor-fixtures.js';

// The real metadata of the demo tables.
const tables = postgresCase('scenario-selective-filter').tables;
const analyze = (sql: string) => analyzePostgresQuery(sql, tables);
const predicates = async (sql: string) =>
  (await analyze(sql)).predicates.map(({ table, column, kind, operator, derivedFrom }) => `${table}.${column} ${kind} ${operator}${derivedFrom ? ' derived' : ''}`);
const ignored = async (sql: string) => (await analyze(sql)).ignored.map(({ reason }) => reason).join(' | ');

describe('reading a query from the parse tree', () => {
  it('finds equalities, ranges, IN and BETWEEN, with the column on either side', async () => {
    expect(
      await predicates(`SELECT id FROM orders WHERE customer_id = 42 AND 5 < total_cents AND status IN ('pending', 'shipped')
        AND ordered_at BETWEEN '2025-01-01' AND '2025-02-01' AND id >= $1`),
    ).toEqual([
      'orders.customer_id equality =',
      'orders.total_cents range <',
      'orders.status equality IN',
      'orders.ordered_at range BETWEEN',
      'orders.id range >=',
    ]);
  });

  it('treats any expression without a column as a value', async () => {
    expect(await predicates("SELECT id FROM orders WHERE ordered_at > now() - interval '7 days' AND total_cents = -1 AND status = 'x'::text")).toEqual([
      'orders.ordered_at range >',
      'orders.total_cents equality =',
      'orders.status equality =',
    ]);
  });

  it('is not fooled by text that looks like a condition', async () => {
    expect(await predicates("SELECT id FROM orders WHERE status = 'customer_id = 1'")).toEqual(['orders.status equality =']);
    expect(await predicates("SELECT 'WHERE customer_id = 1' AS note FROM orders")).toEqual([]);
  });

  it('resolves aliases, schemas and unqualified columns', async () => {
    const shape = await analyze('SELECT o.id FROM shop.orders o JOIN order_items i ON i.order_id = o.id WHERE customer_id = 1 AND i.quantity > 2');
    expect(shape.tables.map(({ alias, table }) => `${alias}=${table.name}`)).toEqual(['o=orders', 'i=order_items']);
    expect(shape.joins).toEqual([{ left: { alias: 'i', table: 'order_items', column: 'order_id' }, right: { alias: 'o', table: 'orders', column: 'id' } }]);
    expect(shape.predicates.map(({ alias, column }) => `${alias}.${column}`)).toEqual(['o.customer_id', 'i.quantity']);
  });

  it('leaves out a column whose table is ambiguous', async () => {
    // Both orders and payments have a status column.
    expect(await predicates("SELECT 1 FROM orders o JOIN payments p ON p.order_id = o.id WHERE status = 'x'")).toEqual([]);
  });

  it('infers an equality through a join, as PostgreSQL does', async () => {
    expect(await predicates('SELECT 1 FROM products p JOIN order_items i ON i.product_id = p.id WHERE p.id = 321')).toEqual([
      'products.id equality =',
      'order_items.product_id equality = derived',
    ]);
  });

  it('says what it could not use, and why', async () => {
    const reasons = await ignored("SELECT id FROM customers WHERE (id = 1 OR id = 2) AND lower(email) = 'x' AND email LIKE 'a%' AND city IS NULL AND country_code <> 'IN' AND NOT (id > 3)");
    expect(reasons).toContain('Conditions combined with OR are not used.');
    expect(reasons).toContain('applies a function');
    expect(reasons).toContain('LIKE on email');
    expect(reasons).toContain('IS NULL');
    expect(reasons).toContain('The operator <> on country_code');
    expect(reasons).toContain('inside NOT');
    expect(await predicates("SELECT id FROM customers WHERE (id = 1 OR id = 2) AND country_code = 'IN'")).toEqual(['customers.country_code equality =']);
  });

  it('reads ORDER BY with its directions, and LIMIT', async () => {
    const shape = await analyze('SELECT id FROM orders ORDER BY customer_id, ordered_at DESC NULLS LAST LIMIT 10');
    expect(shape.orderBy.map(({ column, descending, explicitNulls }) => [column, descending, explicitNulls])).toEqual([
      ['customer_id', false, false],
      ['ordered_at', true, true],
    ]);
    expect(shape.limit).toBe(10);
  });

  it('drops ORDER BY when part of it is an expression', async () => {
    const shape = await analyze('SELECT id, total_cents * 2 AS doubled FROM orders ORDER BY id, doubled');
    expect(shape.orderBy).toEqual([]);
    expect(shape.ignored[0]?.reason).toContain('ORDER BY an expression');
  });

  it('skips tables it does not know, and says so', async () => {
    const shape = await analyze('SELECT * FROM pg_class WHERE relname = $1');
    expect(shape.tables).toEqual([]);
    expect(shape.ignored[0]?.reason).toContain('pg_class');
  });

  it('notes the parts it does not analyse', async () => {
    expect(await ignored('WITH x AS (SELECT 1) SELECT id FROM orders WHERE customer_id = 1')).toContain('WITH');
    expect(await ignored('SELECT id FROM orders UNION SELECT id FROM customers')).toContain('UNION');
    expect(await ignored('SELECT * FROM (SELECT id FROM orders) sub')).toContain('Subqueries in FROM');
  });
});
