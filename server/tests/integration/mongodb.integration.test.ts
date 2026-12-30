import { MongoClient } from 'mongodb';
import { afterEach, describe, expect, it } from 'vitest';
import { MongoDbAdapter, type MongoConfig } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { loadEnv } from '../../src/config/env.js';

const env = loadEnv();
const config: MongoConfig = {
  host: env.MONGO_HOST,
  port: env.MONGO_PORT,
  database: env.MONGO_DB,
  user: env.MONGO_APP_USER,
  password: env.MONGO_APP_PASSWORD,
  poolMax: 3,
  timeoutMs: env.HEALTH_TIMEOUT_MS,
};

describe('MongoDbAdapter against a real server', () => {
  let adapter: MongoDbAdapter;
  afterEach(() => adapter.close());

  it('reports the server version, database and round-trip time', async () => {
    adapter = new MongoDbAdapter(config);
    const health = await adapter.checkHealth();
    if (health.status !== 'up') throw new Error(health.error.message);

    expect(health.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(health.database).toBe(env.MONGO_DB);
    expect(health.latencyMs).toBeGreaterThan(0);
  });

  it('reuses one connection for checks in sequence and never exceeds the pool limit', async () => {
    adapter = new MongoDbAdapter(config);
    await adapter.checkHealth();
    expect((await adapter.checkHealth()).pool).toMatchObject({ open: 1, inUse: 0 });

    await Promise.all(Array.from({ length: 20 }, () => adapter.checkHealth()));
    expect((await adapter.checkHealth()).pool.open).toBeLessThanOrEqual(3);
  });

  it('identifies a wrong password', async () => {
    adapter = new MongoDbAdapter({ ...config, password: 'wrong' });
    expect(await adapter.checkHealth()).toMatchObject({ status: 'down', error: { code: '18' } });
  });

  it('connects as a user that cannot write', async () => {
    adapter = new MongoDbAdapter(config);
    const client = new MongoClient(`mongodb://${config.host}:${config.port}`, {
      auth: { username: config.user, password: config.password },
      authSource: config.database,
      directConnection: true,
      serverSelectionTimeoutMS: config.timeoutMs,
    });
    const write = client.db(config.database).collection('probe').insertOne({ probe: true });
    await expect(write).rejects.toMatchObject({ code: 13 });
    await client.close();
  });
});
