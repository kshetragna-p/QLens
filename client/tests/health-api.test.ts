import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchHealthReport } from '../src/api/health';

const signal = new AbortController().signal;
const report = { status: 'degraded', checkedAt: 'now', uptimeSeconds: 1, databases: {} };

function stubFetch(response: Response) {
  vi.stubGlobal('fetch', () => Promise.resolve(response));
}

describe('fetchHealthReport', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('accepts a report sent with HTTP 503', async () => {
    stubFetch(Response.json(report, { status: 503 }));
    await expect(fetchHealthReport(signal)).resolves.toEqual(report);
  });

  it('rejects the empty reply the Vite proxy sends when the server is off', async () => {
    stubFetch(new Response('', { status: 500 }));
    await expect(fetchHealthReport(signal)).rejects.toThrow();
  });

  it('rejects JSON that is not a health report', async () => {
    stubFetch(Response.json({ error: { code: 'INTERNAL_ERROR' } }, { status: 500 }));
    await expect(fetchHealthReport(signal)).rejects.toThrow('HTTP 500');
  });
});
