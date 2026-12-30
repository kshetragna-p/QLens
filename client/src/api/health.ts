import type { HealthReport } from '../types/health';

const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Fetches the health report. HTTP 503 is a normal answer here: the server is running and is
 * reporting that a database is down. Only a reply that is not a report counts as a failure,
 * such as the plain-text error Vite's proxy returns when the server is not running.
 */
export async function fetchHealthReport(signal: AbortSignal): Promise<HealthReport> {
  const response = await fetch('/api/health', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  const body: unknown = await response.json();
  if (!isHealthReport(body)) throw new Error(`Unexpected reply, HTTP ${response.status}`);
  return body;
}

function isHealthReport(body: unknown): body is HealthReport {
  return typeof body === 'object' && body !== null && 'databases' in body && 'checkedAt' in body;
}
