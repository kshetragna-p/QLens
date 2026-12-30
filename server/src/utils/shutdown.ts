import type { Server } from 'node:http';
import { logger } from './logger.js';

interface ShutdownOptions {
  server: Server;
  /** Database pools and clients, closed after the last request. */
  adapters: { close(): Promise<void> }[];
  timeoutMs: number;
  exit?: (code: number) => void;
}

/**
 * Returns a signal handler that stops the process in dependency order: finish requests
 * first, because they may still need a database, then close the database pools.
 */
export function createShutdown({
  server,
  adapters,
  timeoutMs,
  exit = (code) => process.exit(code),
}: ShutdownOptions) {
  let started = false;

  return async (signal: string): Promise<void> => {
    if (started) return;
    started = true;
    logger.info('Shutting down', { signal });

    // Last resort for a request or connection that never finishes. unref() stops the
    // timer itself from keeping the process alive.
    const deadline = setTimeout(() => {
      logger.error('Shutdown timed out, forcing exit', { timeoutMs });
      exit(1);
    }, timeoutMs);
    deadline.unref();

    await closeServer(server);
    const results = await Promise.allSettled(adapters.map((adapter) => adapter.close()));
    clearTimeout(deadline);

    const failures = results.filter((result) => result.status === 'rejected');
    for (const failure of failures) {
      logger.error('A database pool did not close cleanly', { reason: String(failure.reason) });
    }
    logger.info('Shutdown complete');
    exit(failures.length === 0 ? 0 : 1);
  };
}

/**
 * Stops new connections and waits for active requests. close() drops connections that are
 * idle right now, but one that finishes its request later would stay open as keep-alive,
 * so idle connections are swept until the server reports that it has closed.
 */
function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    const sweep = setInterval(() => server.closeIdleConnections(), 50);
    server.close(() => {
      clearInterval(sweep);
      resolve();
    });
  });
}
