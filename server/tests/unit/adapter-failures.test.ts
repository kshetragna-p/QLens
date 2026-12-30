import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseAdapter } from '../../src/adapters/database-adapter.js';
import { MongoDbAdapter } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { findClosedPort, startSilentServer } from '../helpers/silent-server.js';

// These use the real drivers against real sockets. No database is needed to prove how the
// adapters behave when there is no working database.
const TIMEOUT_MS = 300;
const login = { host: '127.0.0.1', database: 'qlens', user: 'u', password: 'p', poolMax: 2 };

const engines = [
  ['postgres', (port: number) => new PostgresAdapter({ ...login, port, timeoutMs: TIMEOUT_MS })],
  ['mongodb', (port: number) => new MongoDbAdapter({ ...login, port, timeoutMs: TIMEOUT_MS })],
] as const;

describe.each(engines)('%s adapter without a working database', (_name, createAdapter) => {
  let adapter: DatabaseAdapter;
  afterEach(() => adapter.close());

  it('reports ECONNREFUSED when nothing is listening', async () => {
    adapter = createAdapter(await findClosedPort());
    expect(await adapter.checkHealth()).toMatchObject({
      status: 'down',
      error: { code: 'ECONNREFUSED' },
    });
  });

  it('gives up within the timeout when the server never replies', async () => {
    const silent = await startSilentServer();
    adapter = createAdapter(silent.port);

    const startedAt = Date.now();
    const health = await adapter.checkHealth();
    const elapsed = Date.now() - startedAt;
    await silent.stop();

    expect(health).toMatchObject({ status: 'down', error: { code: 'ETIMEDOUT' } });
    expect(elapsed).toBeLessThan(TIMEOUT_MS * 4);
  });

  it('can be closed twice', async () => {
    adapter = createAdapter(await findClosedPort());
    await adapter.close();
    await expect(adapter.close()).resolves.toBeUndefined();
  });
});
