import {
  MONGO_COMMANDS,
  MONGO_FILTER_OPERATORS,
  MONGO_JAVASCRIPT_OPERATORS,
  MONGO_PIPELINE_STAGES,
  MONGO_WRITE_STAGES,
  QUERY_LIMITS,
  SQL_STATEMENTS,
} from '../config/query-rules.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { SupportedOperations } from '../types/operations.js';

/** Describes the rules in config/query-rules.ts. It needs no database. */
export function getSupportedOperations(engine: DatabaseEngine): SupportedOperations {
  return engine === 'postgres' ? POSTGRES : MONGODB;
}

const POSTGRES: SupportedOperations = {
  engine: 'postgres',
  allowed: [
    { title: 'Statements', names: [...Object.values(SQL_STATEMENTS), 'WITH ... SELECT'] },
    {
      title: 'Inside SELECT',
      names: ['WHERE', 'JOIN', 'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'UNION', 'aggregate and window functions', 'subqueries'],
    },
  ],
  rejected: [
    { title: 'Writes, also inside WITH', names: ['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'SELECT INTO', 'SELECT FOR UPDATE'] },
    { title: 'Other statements', names: ['CREATE', 'ALTER', 'DROP', 'COPY', 'SET', 'BEGIN', 'COMMIT', 'more than one statement'] },
  ],
  examples: [
    {
      title: 'Join, group and filter groups',
      query: `SELECT c.city, count(*) AS orders, sum(o.total_cents) / 100 AS revenue
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE o.status = 'delivered'
GROUP BY c.city
HAVING count(*) > 100
ORDER BY revenue DESC;`,
    },
    {
      title: 'Common table expression',
      query: `WITH spending AS (
  SELECT customer_id, sum(total_cents) AS cents
  FROM orders
  GROUP BY customer_id
)
SELECT c.full_name, s.cents / 100 AS spent
FROM spending s
JOIN customers c ON c.id = s.customer_id
WHERE s.cents > (SELECT avg(cents) * 5 FROM spending)
ORDER BY s.cents DESC;`,
    },
  ],
  limits: QUERY_LIMITS,
};

const MONGODB: SupportedOperations = {
  engine: 'mongodb',
  allowed: [
    { title: 'Commands', names: MONGO_COMMANDS },
    { title: 'Filter operators', names: MONGO_FILTER_OPERATORS },
    { title: 'Pipeline stages', names: MONGO_PIPELINE_STAGES },
  ],
  rejected: [
    { title: 'Stages that write, at any depth', names: MONGO_WRITE_STAGES },
    { title: 'JavaScript in the database, at any depth', names: MONGO_JAVASCRIPT_OPERATORS },
  ],
  examples: [
    {
      title: 'find',
      query: JSON.stringify(
        {
          find: 'orders',
          filter: { status: 'returned', totalCents: { $gte: 50_000 } },
          projection: { customerId: 1, totalCents: 1 },
          sort: { totalCents: -1 },
          limit: 10,
        },
        null,
        2,
      ),
    },
    {
      title: 'countDocuments',
      query: JSON.stringify({ countDocuments: 'orders', filter: { status: 'pending' } }, null, 2),
    },
    {
      title: 'aggregate',
      query: JSON.stringify(
        {
          aggregate: 'orders',
          pipeline: [
            { $match: { status: 'delivered' } },
            { $group: { _id: '$shipTo.city', orders: { $sum: 1 }, cents: { $sum: '$totalCents' } } },
            { $sort: { cents: -1 } },
          ],
        },
        null,
        2,
      ),
    },
  ],
  limits: QUERY_LIMITS,
};
