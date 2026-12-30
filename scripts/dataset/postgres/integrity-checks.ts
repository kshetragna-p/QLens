/**
 * Each query counts rows that break a rule, so 0 means the rule holds.
 *
 * Foreign keys already guarantee the first rule. Checking it anyway proves that the
 * constraints exist and work, not only that they were written.
 */
export const INTEGRITY_CHECKS: { name: string; sql: string }[] = [
  {
    name: 'every reference points to an existing row',
    sql: `SELECT
      (SELECT count(*) FROM shop.categories c WHERE c.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM shop.categories p WHERE p.id = c.parent_id)) +
      (SELECT count(*) FROM shop.products p WHERE NOT EXISTS (SELECT 1 FROM shop.categories c WHERE c.id = p.category_id)) +
      (SELECT count(*) FROM shop.orders o WHERE NOT EXISTS (SELECT 1 FROM shop.customers c WHERE c.id = o.customer_id)) +
      (SELECT count(*) FROM shop.order_items i WHERE NOT EXISTS (SELECT 1 FROM shop.orders o WHERE o.id = i.order_id)) +
      (SELECT count(*) FROM shop.order_items i WHERE NOT EXISTS (SELECT 1 FROM shop.products p WHERE p.id = i.product_id)) +
      (SELECT count(*) FROM shop.payments y WHERE NOT EXISTS (SELECT 1 FROM shop.orders o WHERE o.id = y.order_id))`,
  },
  {
    name: 'all 6 foreign keys exist and are validated',
    sql: `SELECT 6 - count(*) FROM pg_constraint
          WHERE connamespace = 'shop'::regnamespace AND contype = 'f' AND convalidated`,
  },
  {
    name: 'every order total equals the sum of its items',
    sql: `SELECT count(*) FROM shop.orders o
          LEFT JOIN (SELECT order_id, sum(quantity * unit_price_cents) AS total
                     FROM shop.order_items GROUP BY order_id) i ON i.order_id = o.id
          WHERE i.total IS DISTINCT FROM o.total_cents`,
  },
  {
    name: 'every order has a payment for its full amount',
    sql: `SELECT count(*) FROM shop.orders o
          LEFT JOIN (SELECT order_id, min(amount_cents) AS low, max(amount_cents) AS high
                     FROM shop.payments GROUP BY order_id) p ON p.order_id = o.id
          WHERE p.low IS DISTINCT FROM o.total_cents OR p.high IS DISTINCT FROM o.total_cents`,
  },
  {
    name: 'every delivered order was paid exactly once',
    sql: `SELECT count(*) FROM shop.orders o
          LEFT JOIN (SELECT order_id, count(*) AS paid FROM shop.payments
                     WHERE status = 'captured' GROUP BY order_id) p ON p.order_id = o.id
          WHERE o.status = 'delivered' AND p.paid IS DISTINCT FROM 1`,
  },
  {
    name: 'no customer ordered before signing up',
    sql: `SELECT count(*) FROM shop.orders o JOIN shop.customers c ON c.id = o.customer_id
          WHERE o.ordered_at < c.signed_up_at`,
  },
];
