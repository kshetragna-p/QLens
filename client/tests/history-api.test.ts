import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearHistory, deleteHistoryEntry, fetchHistory, saveQuery } from '../src/api/history';
import { deleteBenchmarks, listBenchmarks } from '../src/api/benchmarks';

const stubFetch = (response: Response) => vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(response)));

describe('the history client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends only the filters that are set', async () => {
    stubFetch(Response.json({ entries: [], total: 0 }));
    await fetchHistory({ engine: 'postgres', search: '', limit: 50, offset: 100 });
    expect(fetch).toHaveBeenCalledWith('/api/history?engine=postgres&limit=50&offset=100', {});
  });

  it('clears one database and returns the count', async () => {
    stubFetch(Response.json({ deleted: 3 }));
    await expect(clearHistory('mongodb')).resolves.toBe(3);
    expect(fetch).toHaveBeenCalledWith('/api/history?engine=mongodb', { method: 'DELETE' });
  });

  it('accepts 204 for a delete, and reports the server\u2019s message otherwise', async () => {
    stubFetch(new Response(null, { status: 204 }));
    await expect(deleteHistoryEntry('a')).resolves.toBeUndefined();
    stubFetch(Response.json({ error: { message: 'No history entry has the ID a.' } }, { status: 404 }));
    await expect(deleteHistoryEntry('a')).rejects.toThrow('No history entry has the ID a.');
  });

  it('reports a duplicate saved-query name', async () => {
    stubFetch(Response.json({ error: { code: 'SAVED_QUERY_EXISTS', message: 'A saved query is already called x.' } }, { status: 409 }));
    await expect(saveQuery({ name: 'x', engine: 'postgres', query: 'SELECT 1' })).rejects.toThrow('already called x');
  });

  it('lists and deletes benchmarks by tag', async () => {
    stubFetch(Response.json([]));
    await listBenchmarks({ tag: 'lab:pg-join:', limit: 50 });
    expect(fetch).toHaveBeenCalledWith('/api/benchmarks?tag=lab%3Apg-join%3A&limit=50', {});
    stubFetch(Response.json({ deleted: 2 }));
    await expect(deleteBenchmarks('lab:pg-join:small:')).resolves.toBe(2);
    expect(fetch).toHaveBeenCalledWith('/api/benchmarks?tag=lab%3Apg-join%3Asmall%3A', { method: 'DELETE' });
  });
});
