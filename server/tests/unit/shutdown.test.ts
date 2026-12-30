import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createShutdown } from '../../src/utils/shutdown.js';
import { fakeAdapter, up } from '../helpers/fake-adapter.js';

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

describe('createShutdown', () => {
  it('waits for the active request before closing the databases', async () => {
    const events: string[] = [];
    const server = createServer((_req, res) => {
      setTimeout(() => {
        events.push('request finished');
        res.end();
      }, 100);
    });
    const port = await listen(server);
    const adapter = {
      ...fakeAdapter(up('postgres')),
      close: () => {
        events.push('database closed');
        return Promise.resolve();
      },
    };
    const exit = vi.fn();
    const requestReceived = new Promise((resolve) => server.once('request', resolve));
    get({ port, host: '127.0.0.1' }).on('error', () => undefined);
    await requestReceived;

    await createShutdown({ server, adapters: [adapter], timeoutMs: 1000, exit })('SIGTERM');
    expect(events).toEqual(['request finished', 'database closed']);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('ignores a second signal', async () => {
    const server = createServer();
    await listen(server);
    const close = vi.fn(() => Promise.resolve());
    const adapter = { ...fakeAdapter(up('postgres')), close };
    const shutdown = createShutdown({ server, adapters: [adapter], timeoutMs: 1000, exit: vi.fn() });

    await Promise.all([shutdown('SIGINT'), shutdown('SIGINT')]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('forces exit code 1 when a database never closes', async () => {
    const server = createServer();
    await listen(server);
    const adapter = { ...fakeAdapter(up('mongodb')), close: () => new Promise<void>(() => undefined) };
    const exit = vi.fn();

    void createShutdown({ server, adapters: [adapter], timeoutMs: 50, exit })('SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  });
});
