import { afterEach, describe, expect, it, vi } from 'vitest';
import { runQuery } from '../src/api/databases';

const stubFetch = (response: Response) => vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(response)));

describe('runQuery', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends JSON and returns the result', async () => {
    const result = { engine: 'postgres', rows: [] };
    stubFetch(Response.json(result));
    await expect(runQuery('postgres', 'SELECT 1', { maxRows: 5 })).resolves.toEqual(result);
    expect(fetch).toHaveBeenCalledWith(
      '/api/databases/postgres/query',
      expect.objectContaining({ method: 'POST', body: '{"query":"SELECT 1","maxRows":5}' }),
    );
  });

  it('keeps what the database said about a rejected query', async () => {
    const database = { code: '42601', position: 8 };
    stubFetch(Response.json({ error: { code: 'QUERY_REJECTED', message: 'bad', database } }, { status: 422 }));
    await expect(runQuery('postgres', 'x', {})).rejects.toMatchObject({ message: 'bad', database });
  });

  it('includes validation details in the message', async () => {
    const details = [{ path: 'query', message: 'Enter a query' }];
    stubFetch(Response.json({ error: { code: 'V', message: 'Not valid.', details } }, { status: 400 }));
    await expect(runQuery('postgres', '', {})).rejects.toThrow('Not valid. query: Enter a query');
  });

  it('explains when the server is off', async () => {
    stubFetch(new Response('', { status: 500 }));
    await expect(runQuery('postgres', 'x', {})).rejects.toMatchObject({ code: 'SERVER_UNREACHABLE' });
  });
});
