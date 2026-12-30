import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { PostgresAdapter, type PostgresConfig } from '../../src/adapters/postgres/postgres-adapter.js';
import { loadEnv } from '../../src/config/env.js';

const env = loadEnv();
const config: PostgresConfig = {
  host: env.POSTGRES_HOST,
  port: env.POSTGRES_PORT,
  database: env.POSTGRES_DB,
  user: env.POSTGRES_APP_USER,
  password: env.POSTGRES_APP_PASSWORD,
  poolMax: 3,
  timeoutMs: env.HEALTH_TIMEOUT_MS,
};

describe('PostgresAdapter against a real server', () => {
  let adapter: PostgresAdapter;
  afterEach(() => adapter.close());

  it('reports the server version, database and round-trip time', async () => {
    adapter = new PostgresAdapter(config);
    const health = await adapter.checkHealth();
    if (health.status !== 'up') throw new Error(health.error.message);

    expect(health.version).toMatch(/^\d+\.\d+$/);
    expect(health.database).toBe(env.POSTGRES_DB);
    expect(health.latencyMs).toBeGreaterThan(0);
  });

  it('reuses one connection for checks in sequence and never exceeds the pool limit', async () => {
    adapter = new PostgresAdapter(config);
    await adapter.checkHealth();
    expect((await adapter.checkHealth()).pool.open).toBe(1);

    await Promise.all(Array.from({ length: 20 }, () => adapter.checkHealth()));
    expect((await adapter.checkHealth()).pool.open).toBeLessThanOrEqual(3);
  });

  it('identifies a wrong password', async () => {
    adapter = new PostgresAdapter({ ...config, password: 'wrong' });
    expect(await adapter.checkHealth()).toMatchObject({ status: 'down', error: { code: '28P01' } });
  });

  it('identifies a missing database', async () => {
    adapter = new PostgresAdapter({ ...config, database: 'does_not_exist' });
    expect(await adapter.checkHealth()).toMatchObject({ status: 'down', error: { code: '3D000' } });
  });

  it('connects as a role with no administrative rights', async () => {
    adapter = new PostgresAdapter(config);
    const client = new pg.Client(config);
    await client.connect();
    const { rows } = await client.query(
      `SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user`,
    );
    await client.end();
    expect(rows).toEqual([{ rolsuper: false, rolcreatedb: false, rolcreaterole: false }]);
  });
});
