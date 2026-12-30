import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoDbAdapter } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { loadEnv } from '../../src/config/env.js';
import { parseMongoCommand } from '../../src/validators/mongo-command.validator.js';

const env = loadEnv();
const limits = { maxRows: 10, timeoutMs: 5_000 };

let adapter: MongoDbAdapter;
beforeAll(() => {
  adapter = new MongoDbAdapter({
    host: env.MONGO_HOST,
    port: env.MONGO_PORT,
    database: env.MONGO_DB,
    user: env.MONGO_APP_USER,
    password: env.MONGO_APP_PASSWORD,
    poolMax: 5,
    timeoutMs: env.HEALTH_TIMEOUT_MS,
  });
});
afterAll(() => adapter.close());

const run = (command: object, options = {}) =>
  adapter.runCommand(parseMongoCommand(JSON.stringify(command)), { ...limits, ...options });

describe('running queries on a real MongoDB', () => {
  it('runs find with filter, projection, sort and limit', async () => {
    const result = await run({ find: 'customers', projection: { email: 1 }, sort: { _id: 1 }, limit: 2 });
    expect(result.documents.map(({ _id }) => _id)).toEqual([1, 2]);
    expect(Object.keys(result.documents[0] ?? {})).toEqual(['_id', 'email']);
    expect(result.truncated).toBe(false);
  });

  it('runs an aggregation', async () => {
    const result = await run({
      aggregate: 'orders',
      pipeline: [{ $group: { _id: null, orders: { $sum: 1 } } }],
    });
    expect(result.documents[0]?.orders).toBeGreaterThanOrEqual(10_000);
  });

  it('reads only the documents asked for from a large collection', async () => {
    const result = await run({ find: 'orders' });
    expect(result.documents).toHaveLength(10);
    expect(result.truncated).toBe(true);
  });

  it('filters on dates and returns them as Extended JSON', async () => {
    const cutoff = '2025-06-01T00:00:00Z';
    const findDates = async (filter: object, direction: 1 | -1) => {
      const { documents } = await run({
        find: 'orders',
        filter: { orderedAt: filter },
        projection: { orderedAt: 1 },
        sort: { orderedAt: direction },
        limit: 5,
      });
      return documents.map(({ orderedAt }) => orderedAt as { $date: string });
    };

    // The dataset covers 2024 and 2025. These are the five orders closest to the cutoff on
    // each side, so a filter that is ignored or shifted cannot pass.
    const onOrAfter = await findDates({ $gte: { $date: cutoff } }, 1);
    const before = await findDates({ $lt: { $date: cutoff } }, -1);
    expect(onOrAfter).toHaveLength(5);
    expect(before).toHaveLength(5);

    const isoDate = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/) as string;
    for (const date of [...onOrAfter, ...before]) expect(date).toEqual({ $date: isoDate });

    const cutoffTime = Date.parse(cutoff);
    expect(onOrAfter.every(({ $date }) => Date.parse($date) >= cutoffTime)).toBe(true);
    expect(before.every(({ $date }) => Date.parse($date) < cutoffTime)).toBe(true);

    // MongoDB compares only values of the same type, so plain text never matches a stored
    // date. This proves that the filters above reached MongoDB as real dates.
    expect(await findDates({ $gte: cutoff }, 1)).toEqual([]);
  });

  it('passes on what MongoDB says about a value it refuses', async () => {
    await expect(run({ find: 'orders', filter: { totalCents: { $in: 5 } } })).rejects.toMatchObject({
      statusCode: 422,
      database: { code: 'BadValue' },
    });
  });

  it('reports a misspelled collection, which MongoDB itself does not', async () => {
    await expect(run({ find: 'ordrs' })).rejects.toMatchObject({
      database: { code: 'NamespaceNotFound' },
    });
    expect((await run({ find: 'orders', filter: { _id: -1 } })).documents).toEqual([]);
  });

  it('stops a slow query at its time limit, and the connection still works', async () => {
    // Builds an array of at least 100,000 numbers for each of the 10,000 or more orders. The size
    // depends on _id so that MongoDB cannot compute it once and reuse it.
    const size = { $size: { $range: [0, { $add: ['$_id', 100_000] }] } };
    const command = { aggregate: 'orders', pipeline: [{ $match: { $expr: { $lt: [size, 0] } } }] };
    await expect(run(command, { timeoutMs: 200 })).rejects.toMatchObject({ code: 'QUERY_TIMEOUT' });
    expect((await run({ find: 'products', limit: 1 })).documents).toHaveLength(1);
  });
});

describe('countDocuments', () => {
  it('counts with and without a filter, matching an aggregation', async () => {
    const [all] = (await run({ countDocuments: 'orders' })).documents;
    const [pending] = (await run({ countDocuments: 'orders', filter: { status: 'pending' } })).documents;
    const grouped = await run({
      aggregate: 'orders',
      pipeline: [{ $match: { status: 'pending' } }, { $count: 'n' }],
    });
    expect(all?.count).toBeGreaterThanOrEqual(10_000);
    expect(pending?.count).toBeGreaterThan(0);
    expect(pending?.count).toBe(grouped.documents[0]?.n);
  });

  it('returns 0 when nothing matches, and honours limit', async () => {
    expect((await run({ countDocuments: 'orders', filter: { _id: -1 } })).documents).toEqual([{ count: 0 }]);
    expect((await run({ countDocuments: 'orders', limit: 7 })).documents).toEqual([{ count: 7 }]);
  });
});

describe('limits and permissions on a real MongoDB', () => {
  it('stops at the size limit before the row limit', async () => {
    const padding = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`c${i}`, 'x'.repeat(1_900)]));
    const pipeline = [{ $limit: 1_000 }, { $project: Object.fromEntries(Object.entries(padding).map(([k, v]) => [k, { $literal: v }])) }];
    const result = await adapter.runCommand({ aggregate: 'orders', pipeline }, { maxRows: 1_000, timeoutMs: 10_000 });
    expect(result.truncationReason).toBe('size_limit');
    expect(result.documents.length).toBeLessThan(1_000);
  });

  it('reports a misspelled collection inside $lookup, which MongoDB itself does not', async () => {
    const lookup = { from: 'custmers', localField: 'customerId', foreignField: '_id', as: 'customer' };
    await expect(run({ aggregate: 'orders', pipeline: [{ $limit: 1 }, { $lookup: lookup }] })).rejects.toMatchObject({
      message: 'Collection "custmers" does not exist.',
    });
  });

  it('is refused by MongoDB itself if a write gets past the validator', async () => {
    // Goes straight to the adapter, so only the rights of the database user are left.
    const write = { aggregate: 'orders', pipeline: [{ $limit: 1 }, { $out: 'stolen' }] };
    await expect(adapter.runCommand(write, limits)).rejects.toMatchObject({
      statusCode: 422,
      database: { code: 'Unauthorized' },
    });
  });
});

describe('reading the schema of a real MongoDB', () => {
  it('describes fields, including those inside arrays, and indexes', async () => {
    const collections = await adapter.listCollections(false);
    expect(collections.map(({ name }) => name)).toEqual(['customers', 'orders', 'products']);

    const orders = collections.find(({ name }) => name === 'orders');
    expect(orders).toMatchObject({
      sampledDocuments: 100,
      indexes: [{ name: '_id_', keys: { _id: 1 }, unique: true }],
    });
    expect(orders?.fields).toContainEqual({ path: 'orderedAt', types: ['date'], presence: 1 });
    expect(orders?.fields).toContainEqual({ path: 'shipTo.city', types: ['string'], presence: 1 });
    expect(orders?.fields).toContainEqual({ path: 'items[].quantity', types: ['int'], presence: 1 });

    const customers = collections.find(({ name }) => name === 'customers');
    // partial and sparse were added to the index description in Phase 5 (index advisor), so the advisor
    // can tell when an index covers only some documents. The unique email index is neither.
    expect(customers?.indexes).toContainEqual({ name: 'email_1', keys: { email: 1 }, unique: true, partial: false, sparse: false });
  });

  it('keeps estimated and exact counts apart', async () => {
    const [estimated] = await adapter.listCollections(false);
    expect(estimated?.documentCount.exact).toBeNull();
    for (const { documentCount } of await adapter.listCollections(true)) {
      expect(documentCount.exact).toBeGreaterThan(0);
      expect(documentCount.exact).toBe(documentCount.estimated);
    }
  });
});
