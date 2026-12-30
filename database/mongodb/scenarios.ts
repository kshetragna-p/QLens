import type { Scenario } from '../scenario.js';

/**
 * The MongoDB counterparts of the PostgreSQL scenarios. A collection scan (COLLSCAN) is
 * the equivalent of a sequential scan, and an index scan is called IXSCAN.
 *
 * `index` holds a createIndexes command, so that it is plain data as well.
 */

const json = (command: object) => JSON.stringify(command, null, 2);

function createIndex(collection: string, key: Record<string, 1 | -1>): string {
  const name = Object.entries(key).flat().join('_');
  return JSON.stringify({ createIndexes: collection, indexes: [{ key, name }] });
}

export const MONGODB_SCENARIOS: Scenario[] = [
  {
    id: 'selective-filter',
    title: 'Selective filter: orders of one customer',
    problem: 'A few documents match, but without an index on customerId every order is read.',
    query: json({ find: 'orders', filter: { customerId: 42 }, projection: { items: 0, payments: 0 } }),
    before: ['COLLSCAN'],
    index: createIndex('orders', { customerId: 1 }),
    after: ['IXSCAN', 'customerId_1'],
    gone: ['COLLSCAN'],
  },
  {
    id: 'unselective-filter',
    title: 'Unselective filter: delivered orders',
    problem:
      'About 90% of orders match. PostgreSQL ignores an index here because it estimates costs. MongoDB uses one if it exists, even though reading the whole collection is less work.',
    query: json({ find: 'orders', filter: { status: 'delivered' }, projection: { customerId: 1, totalCents: 1 } }),
    before: ['COLLSCAN'],
    index: createIndex('orders', { status: 1 }),
    after: ['IXSCAN', 'status_1'],
  },
  {
    id: 'rare-value',
    title: 'Same field, rare value: pending orders',
    problem: 'Under 1% of orders match, so the same index on status is worthwhile here.',
    query: json({ find: 'orders', filter: { status: 'pending' }, projection: { customerId: 1, totalCents: 1 } }),
    before: ['COLLSCAN'],
    index: createIndex('orders', { status: 1 }),
    after: ['IXSCAN', 'status_1'],
    gone: ['COLLSCAN'],
  },
  {
    id: 'range',
    title: 'Range: orders in one week',
    problem: 'A date range needs an index on orderedAt. Without one, two years of orders are read.',
    query: json({
      find: 'orders',
      filter: { orderedAt: { $gte: { $date: '2025-03-03T00:00:00Z' }, $lt: { $date: '2025-03-10T00:00:00Z' } } },
      projection: { customerId: 1, totalCents: 1, orderedAt: 1 },
    }),
    before: ['COLLSCAN'],
    index: createIndex('orders', { orderedAt: 1 }),
    after: ['IXSCAN', 'orderedAt_1'],
    gone: ['COLLSCAN'],
  },
  {
    id: 'sort',
    title: 'Sort: the 20 largest orders',
    problem: 'All orders are read and compared to find 20. An index already holds them in order.',
    query: json({ find: 'orders', projection: { customerId: 1, totalCents: 1 }, sort: { totalCents: -1 }, limit: 20 }),
    before: ['COLLSCAN', '"SORT"'],
    index: createIndex('orders', { totalCents: 1 }),
    after: ['IXSCAN', 'totalCents_1'],
    gone: ['"SORT"'],
  },
  {
    id: 'compound',
    title: 'Compound index: latest orders of one customer',
    problem:
      'An index on customerId alone still has to sort. One on customerId and orderedAt finds the documents and returns them in order.',
    query: json({
      find: 'orders',
      filter: { customerId: 1 },
      projection: { status: 1, totalCents: 1, orderedAt: 1 },
      sort: { orderedAt: -1 },
      limit: 10,
    }),
    before: ['COLLSCAN', '"SORT"'],
    index: createIndex('orders', { customerId: 1, orderedAt: 1 }),
    after: ['IXSCAN', 'customerId_1_orderedAt_1'],
    gone: ['"SORT"'],
  },
  {
    id: 'array',
    title: 'Array field: who bought one product',
    problem:
      'PostgreSQL needs a join for this. Here the items are inside the order, and an index on items.productId has one entry per item.',
    query: json({
      find: 'orders',
      filter: { 'items.productId': 321 },
      projection: { customerId: 1, orderedAt: 1, 'items.$': 1 },
    }),
    before: ['COLLSCAN'],
    index: createIndex('orders', { 'items.productId': 1 }),
    after: ['IXSCAN', 'items.productId_1'],
    gone: ['COLLSCAN'],
  },
  {
    id: 'covering-aggregate',
    title: 'Aggregation: revenue in one month',
    problem: 'The index holds both the date and the amount, so the sum is computed without reading any document.',
    query: json({
      aggregate: 'orders',
      pipeline: [
        {
          $match: { orderedAt: { $gte: { $date: '2025-06-01T00:00:00Z' }, $lt: { $date: '2025-07-01T00:00:00Z' } } },
        },
        { $group: { _id: null, orders: { $sum: 1 }, cents: { $sum: '$totalCents' } } },
      ],
    }),
    before: ['COLLSCAN'],
    index: createIndex('orders', { orderedAt: 1, totalCents: 1 }),
    after: ['IXSCAN', 'orderedAt_1_totalCents_1'],
    gone: ['COLLSCAN'],
  },
  {
    id: 'full-aggregate',
    title: 'Aggregation: revenue by category',
    problem:
      'Every item counts, so reading everything is correct. The category is in products, a referenced collection, so $lookup joins it.',
    query: json({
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
        { $sort: { cents: -1 } },
      ],
    }),
    before: ['COLLSCAN'],
  },
];
