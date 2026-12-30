import type { Scenario } from '../scenario.js';

/**
 * Queries that show a performance problem on the demo dataset. The index in each one does
 * not exist after seeding. server/tests/integration checks both plans on a real server.
 */
export const POSTGRES_SCENARIOS: Scenario[] = [
  {
    id: 'selective-filter',
    title: 'Selective filter: orders of one customer',
    problem: 'A few rows match, but without an index on customer_id every order is read.',
    query: `SELECT id, status, total_cents, ordered_at
FROM orders
WHERE customer_id = 42;`,
    before: ['Seq Scan on orders'],
    index: 'CREATE INDEX orders_customer_id_idx ON shop.orders (customer_id)',
    after: ['orders_customer_id_idx'],
  },
  {
    id: 'unselective-filter',
    title: 'Unselective filter: delivered orders',
    problem: 'About 90% of orders match. An index does not help, because reading the whole table is cheaper.',
    query: `SELECT id, customer_id, total_cents
FROM orders
WHERE status = 'delivered';`,
    before: ['Seq Scan on orders'],
    index: 'CREATE INDEX orders_status_idx ON shop.orders (status)',
    // The lesson of this one: the plan does not change.
    after: ['Seq Scan on orders'],
  },
  {
    id: 'rare-value',
    title: 'Same column, rare value: pending orders',
    problem: 'Under 1% of orders match, so the index that was useless for "delivered" pays off here.',
    query: `SELECT id, customer_id, total_cents
FROM orders
WHERE status = 'pending';`,
    before: ['Seq Scan on orders'],
    index: 'CREATE INDEX orders_status_idx ON shop.orders (status)',
    after: ['orders_status_idx'],
  },
  {
    id: 'range',
    title: 'Range: orders in one week',
    problem: 'A date range needs an index on ordered_at. Without one, two years of orders are read.',
    query: `SELECT id, customer_id, total_cents, ordered_at
FROM orders
WHERE ordered_at >= '2025-03-03' AND ordered_at < '2025-03-10';`,
    before: ['Seq Scan on orders'],
    index: 'CREATE INDEX orders_ordered_at_idx ON shop.orders (ordered_at)',
    after: ['orders_ordered_at_idx'],
  },
  {
    id: 'sort',
    title: 'Sort: the 20 largest orders',
    problem: 'All orders are read and compared to find 20. An index already holds them in order.',
    query: `SELECT id, customer_id, total_cents
FROM orders
ORDER BY total_cents DESC
LIMIT 20;`,
    before: ['Seq Scan on orders', 'Sort'],
    index: 'CREATE INDEX orders_total_cents_idx ON shop.orders (total_cents)',
    after: ['orders_total_cents_idx'],
    gone: ['Sort'],
  },
  {
    id: 'compound',
    title: 'Compound index: latest orders of one customer',
    problem:
      'An index on customer_id alone still has to sort. One on (customer_id, ordered_at) finds the rows and returns them in order.',
    query: `SELECT id, status, total_cents, ordered_at
FROM orders
WHERE customer_id = 1
ORDER BY ordered_at DESC
LIMIT 10;`,
    before: ['Seq Scan on orders', 'Sort'],
    index: 'CREATE INDEX orders_customer_id_ordered_at_idx ON shop.orders (customer_id, ordered_at)',
    after: ['orders_customer_id_ordered_at_idx'],
    gone: ['Sort'],
  },
  {
    id: 'join',
    title: 'Join: who bought one product',
    problem: 'The foreign key product_id has no index, so the join reads every order item.',
    query: `SELECT o.id, o.ordered_at, i.quantity
FROM products p
JOIN order_items i ON i.product_id = p.id
JOIN orders o ON o.id = i.order_id
WHERE p.id = 321;`,
    before: ['Seq Scan on order_items'],
    index: 'CREATE INDEX order_items_product_id_idx ON shop.order_items (product_id)',
    after: ['order_items_product_id_idx'],
  },
  {
    id: 'covering-aggregate',
    title: 'Aggregation: revenue in one month',
    problem: 'The index also holds total_cents, so the sum is computed without touching the table.',
    query: `SELECT count(*) AS orders, sum(total_cents) / 100 AS revenue
FROM orders
WHERE ordered_at >= '2025-06-01' AND ordered_at < '2025-07-01';`,
    before: ['Seq Scan on orders', 'Aggregate'],
    index: 'CREATE INDEX orders_ordered_at_total_idx ON shop.orders (ordered_at) INCLUDE (total_cents)',
    after: ['Index Only Scan', 'orders_ordered_at_total_idx'],
  },
  {
    id: 'full-aggregate',
    title: 'Aggregation: revenue by category',
    problem: 'Every item counts towards the result, so reading everything is correct. No index can avoid it.',
    query: `SELECT parent.name AS category,
       count(DISTINCT i.order_id) AS orders,
       sum(i.quantity * i.unit_price_cents) / 100 AS revenue
FROM order_items i
JOIN products p ON p.id = i.product_id
JOIN categories c ON c.id = p.category_id
JOIN categories parent ON parent.id = c.parent_id
GROUP BY parent.name
ORDER BY revenue DESC;`,
    before: ['Seq Scan on order_items', 'Aggregate'],
  },
];
