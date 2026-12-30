import { afterEach, describe, expect, it } from 'vitest';
import { MongoDbAdapter } from '../../src/adapters/mongodb/mongodb-adapter.js';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { findClosedPort, startSilentServer } from '../helpers/silent-server.js';

// Real drivers and real sockets, but no database: these prove what happens to a query when
// the database is stopped or frozen.
const login = { host: '127.0.0.1', database: 'qlens', user: 'u', password: 'p', poolMax: 2, timeoutMs: 300 };
const limits = { maxRows: 10, timeoutMs: 300 };

const engines = [
  ['postgres', (port: number) => {
    const adapter = new PostgresAdapter({ ...login, port });
    return { run: () => adapter.runQuery('SELECT 1', limits), list: () => adapter.listTables(false), close: () => adapter.close() };
  }],
  ['mongodb', (port: number) => {
    const adapter = new MongoDbAdapter({ ...login, port });
    const command = { find: 'orders', filter: {} };
    return { run: () => adapter.runCommand(command, limits), list: () => adapter.listCollections(false), close: () => adapter.close() };
  }],
] as const;

describe.each(engines)('a %s query without a working database', (_name, create) => {
  let close = () => Promise.resolve();
  afterEach(() => close());

  it('fails with 503 when nothing is listening', async () => {
    const adapter = create(await findClosedPort());
    close = adapter.close;
    const unavailable = { statusCode: 503, code: 'DATABASE_UNAVAILABLE' };
    // Every attempt must say so, not only the first: the MongoDB driver changes its error.
    await expect(adapter.run()).rejects.toMatchObject(unavailable);
    await expect(adapter.run()).rejects.toMatchObject(unavailable);
    await expect(adapter.list()).rejects.toMatchObject(unavailable);
  });

  it('gives up when the server never replies', async () => {
    const silent = await startSilentServer();
    const adapter = create(silent.port);
    close = adapter.close;
    const startedAt = Date.now();
    await expect(adapter.run()).rejects.toMatchObject({ statusCode: expect.any(Number) as number });
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    await silent.stop();
  });

  it('tries again on every request, so it recovers once the database starts', async () => {
    const port = await findClosedPort();
    const adapter = create(port);
    close = adapter.close;
    await expect(adapter.run()).rejects.toMatchObject({ statusCode: 503 });

    // Something now listens on the port. It is no database, but it shows a new connection.
    const late = await startSilentServer(port);
    await expect(adapter.run()).rejects.toMatchObject({ statusCode: expect.any(Number) as number });
    expect(late.connections()).toBeGreaterThan(0);
    await late.stop();
  });
});
