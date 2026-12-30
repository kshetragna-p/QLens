import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDatasetConfig } from '../../dataset/config.js';
import { sizeFor } from '../../dataset/generator/generate.js';
import { openMongoDataset, REMOVED_WITH_DATASET } from '../../dataset/mongodb/mongodb-dataset.js';

// Runs in databases of its own, so your loaded dataset and QLens's data are not touched.
const TEST_DATABASE = 'qlens_dataset_test';
const config = loadDatasetConfig();
const request = { sizeName: 'test', size: sizeFor(2_000), seed: 42 };

const client = new MongoClient(`mongodb://${config.MONGO_HOST}:${config.MONGO_PORT}`, {
  auth: { username: config.MONGO_ADMIN_USER, password: config.MONGO_ADMIN_PASSWORD },
  authSource: 'admin',
  directConnection: true,
  serverSelectionTimeoutMS: 5_000,
});
const shop = client.db(TEST_DATABASE);
const metadata = client.db(`${TEST_DATABASE}_meta`);
const dataset = openMongoDataset({ ...config, MONGO_DB: TEST_DATABASE });

async function dropTestDatabases() {
  await shop.dropDatabase();
  await metadata.dropDatabase();
}
beforeAll(dropTestDatabases);
afterAll(async () => {
  await dropTestDatabases();
  await dataset.close();
  await client.close();
});

const fingerprints = async () => (await dataset.inspect()).tables.map((table) => [table.name, table.fingerprint]);

describe('the MongoDB dataset', () => {
  it('has the expected counts, structure and references', async () => {
    await dataset.seed(request);
    const report = await dataset.inspect();
    const counts = Object.fromEntries(report.tables.map(({ name, exactRows }) => [name, exactRows]));
    expect(counts).toEqual({ customers: 400, products: 100, orders: 2_000 });
    expect(report.checks.filter(({ violations }) => violations !== 0)).toEqual([]);
    expect(report.load).toMatchObject({ size: 'test', seed: 42 });
  });

  it('has only the essential indexes', async () => {
    const { tables } = await dataset.inspect();
    expect(Object.fromEntries(tables.map(({ name, indexes }) => [name, indexes]))).toEqual({
      customers: ['_id_', 'email_1'],
      products: ['_id_', 'sku_1'],
      orders: ['_id_'],
    });
  });

  it('is identical after seeding again, and different with another seed', async () => {
    const first = await fingerprints();
    await dataset.seed(request);
    expect(await fingerprints()).toEqual(first);
    await dataset.seed({ ...request, seed: 7 });
    expect(await fingerprints()).not.toEqual(first);
  });

  it.each([
    ['an unknown status', { $set: { status: 'lost' } }],
    ['an order without items', { $set: { items: [] } }],
    ['a field nobody declared', { $set: { extra: 1 } }],
    ['a total that is text', { $set: { totalCents: '12' } }],
  ])('rejects %s', async (_name, update) => {
    // 121 is MongoDB's DocumentValidationFailure.
    await expect(shop.collection('orders').updateOne({}, update)).rejects.toMatchObject({ code: 121 });
  });

  it('keeps query history when the dataset is reset or seeded again', async () => {
    const history = metadata.collection('query_history');
    await history.insertOne({ query: 'kept' });
    await shop.collection('orders').createIndex({ customerId: 1 });

    await dataset.reset();
    expect((await dataset.inspect()).tables).toEqual([]);
    expect(await history.countDocuments()).toBe(1);

    await dataset.seed(request);
    expect(await history.countDocuments()).toBe(1);
    const orders = (await dataset.inspect()).tables.find(({ name }) => name === 'orders');
    expect(orders?.indexes).toEqual(['_id_']);
  });

  it('records in the change log that reloading removed the indexes QLens created', async () => {
    const log = metadata.collection('index_changes');
    await log.insertMany([
      { action: 'create', indexName: 'qlens_status_1', target: 'orders', columns: [{ name: 'status', order: 'asc' }], command: 'createIndexes', succeeded: true },
      { action: 'create', indexName: 'qlens_city_1', target: 'orders', columns: [], command: 'createIndexes', succeeded: true },
      { action: 'drop', indexName: 'qlens_city_1', target: 'orders', columns: [], command: 'dropIndexes', succeeded: true },
    ]);

    await dataset.seed(request);
    const entries = async (name: string) => (await log.find({ indexName: name }).sort({ _id: 1 }).toArray()).map(({ action, command }) => [String(action), String(command)]);
    expect(await entries('qlens_status_1')).toEqual([['create', 'createIndexes'], ['drop', REMOVED_WITH_DATASET]]);
    expect(await entries('qlens_city_1')).toEqual([['create', 'createIndexes'], ['drop', 'dropIndexes']]);
    await dataset.reset();
    expect(await entries('qlens_status_1')).toHaveLength(2);
  });
});
