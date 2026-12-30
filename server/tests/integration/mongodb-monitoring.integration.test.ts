import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoDbAdapter } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { loadEnv } from '../../src/config/env.js';
import { collectMongo } from '../../src/monitoring/mongodb-monitor.js';
import { toSample } from '../../src/monitoring/rates.js';

// Needs MongoDB with the dataset loaded by npm run db:seed, which grants the qlensMonitoring role.
const env = loadEnv();
let adapter: MongoDbAdapter;
beforeAll(() => {
  adapter = new MongoDbAdapter({
    host: env.MONGO_HOST,
    port: env.MONGO_PORT,
    database: env.MONGO_DB,
    user: env.MONGO_APP_USER,
    password: env.MONGO_APP_PASSWORD,
    poolMax: 2,
    timeoutMs: env.HEALTH_TIMEOUT_MS,
  });
});
afterAll(() => adapter.close());

describe('MongoDB statistics read by the application user', () => {
  it('reads database, collection, index and server statistics with the monitoring role', async () => {
    const snapshot = await adapter.withDatabase((db) => collectMongo(db), 10_000);
    expect(snapshot.database).toMatchObject({ status: 'available', value: { name: env.MONGO_DB } });
    expect(snapshot.collections.status).toBe('available');
    if (snapshot.collections.status === 'available') {
      const orders = snapshot.collections.value.find(({ name }) => name === 'orders');
      expect(orders?.count).toBeGreaterThanOrEqual(10_000);
      expect(orders?.indexSizes._id_).toBeGreaterThan(0);
    }
    expect(snapshot.indexUsage.status).toBe('available');
    // serverStatus needs the qlensMonitoring role that seeding grants.
    expect(snapshot.server).toMatchObject({ status: 'available', value: { connections: { current: expect.any(Number) as number } } });
    expect(toSample(snapshot).counters).not.toBeNull();
  });

  it('counts the operations between two samples', async () => {
    const first = toSample(await adapter.withDatabase((db) => collectMongo(db), 10_000));
    await adapter.withDatabase((db) => db.collection('orders').find({ customerId: 42 }).toArray(), 10_000);
    const second = toSample(await adapter.withDatabase((db) => collectMongo(db), 10_000));
    expect(second.resetMarker).toBe(first.resetMarker);
    expect((second.counters?.query ?? 0) - (first.counters?.query ?? 0)).toBeGreaterThanOrEqual(1);
  });
});
