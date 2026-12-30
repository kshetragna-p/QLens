import type { ConnectionProblem } from '../types/health.js';

type ErrorDetails = { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };

const NETWORK_PROBLEMS: Record<string, string> = {
  ECONNREFUSED: 'Nothing is listening on the configured host and port. Is the container running?',
  ECONNRESET: 'The database closed the connection. It may be restarting.',
  ENOTFOUND: 'The configured host name could not be resolved.',
  ETIMEDOUT: 'The database did not respond in time.',
};

/**
 * Shared classification of network failures. Each adapter handles its own engine-specific
 * codes first. Driver messages are not forwarded to the client, because they can contain
 * host names, user names or connection strings.
 */
export function describeNetworkError(error: unknown): ConnectionProblem {
  const details = (error ?? {}) as ErrorDetails;

  if (typeof details.code === 'string') {
    const message = NETWORK_PROBLEMS[details.code];
    if (message) return { code: details.code, message };
  }

  // Drivers wrap socket errors. Prefer the inner error, but only if it says something useful.
  if (details.cause) {
    const inner = describeNetworkError(details.cause);
    if (inner.code !== 'UNKNOWN') return inner;
  }

  if (/time(d )?\s?out/i.test(`${String(details.name)} ${String(details.message)}`)) {
    return { code: 'ETIMEDOUT', message: 'The database did not respond in time.' };
  }

  return { code: 'UNKNOWN', message: 'The database check failed. See the server log for details.' };
}
