import { afterAll, beforeAll, expect, it } from 'vitest';
import { MongoDbAdapter } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { loadEnv } from '../../src/config/env.js';

// Later phases compare the two databases, which is only fair if they hold the same data.
const env = loadEnv();
const limits = { maxRows: 100, timeoutMs: 20_000 };
const shared = { poolMax: 1, timeoutMs: env.HEALTH_TIMEOUT_MS };
let postgres: PostgresAdapter;
let mongodb: MongoDbAdapter;

beforeAll(() => {
  postgres = new PostgresAdapter({
    host: env.POSTGRES_HOST,
    port: env.POSTGRES_PORT,
    database: env.POSTGRES_DB,
    user: env.POSTGRES_APP_USER,
    password: env.POSTGRES_APP_PASSWORD,
    ...shared,
  });
  mongodb = new MongoDbAdapter({
    host: env.MONGO_HOST,
    port: env.MONGO_PORT,
    database: env.MONGO_DB,
    user: env.MONGO_APP_USER,
    password: env.MONGO_APP_PASSWORD,
    ...shared,
  });
});
afterAll(() => Promise.all([postgres.close(), mongodb.close()]));

it('gives the same revenue per category from both databases', async () => {
  const sql = await postgres.runQuery(
    `SELECT parent.name, sum(i.quantity * i.unit_price_cents)
     FROM order_items i
     JOIN products p ON p.id = i.product_id
     JOIN categories c ON c.id = p.category_id
     JOIN categories parent ON parent.id = c.parent_id
     GROUP BY parent.name ORDER BY parent.name COLLATE "C"`,
    limits,
  );
  const mongo = await mongodb.runCommand(
    {
      aggregate: 'orders',
      pipeline: [
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.productId',
            cents: { $sum: { $multiply: ['$items.quantity', '$items.unitPriceCents'] } },
          },
        },
        { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'product' } },
        { $group: { _id: { $first: '$product.category.parent' }, cents: { $sum: '$cents' } } },
        { $sort: { _id: 1 } },
      ],
    },
    limits,
  );

  expect(sql.rows).toHaveLength(8);
  expect(mongo.documents.map(({ _id, cents }) => [_id, cents])).toEqual(
    sql.rows.map(([category, cents]) => [category, Number(cents)]),
  );
});
