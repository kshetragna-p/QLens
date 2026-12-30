import { useCallback, useEffect, useState } from 'react';
import { fetchHistory, type HistoryQuery } from '../api/history';
import type { HistoryPage } from '../types/history';

export type HistoryState = { phase: 'loading' } | { phase: 'ready'; page: HistoryPage } | { phase: 'failed'; message: string };

/**
 * One page of the server's history, fetched again whenever the query or `version` changes, or
 * reload() is called. The previous page stays on screen while the next one loads.
 */
export function useHistory(version: number, query: HistoryQuery) {
  const [state, setState] = useState<HistoryState>({ phase: 'loading' });
  const [request, setRequest] = useState(0);
  const key = JSON.stringify(query);

  useEffect(() => {
    const controller = new AbortController();
    fetchHistory(JSON.parse(key) as HistoryQuery, controller.signal).then(
      (page) => setState({ phase: 'ready', page }),
      (error: unknown) => !controller.signal.aborted && setState({ phase: 'failed', message: error instanceof Error ? error.message : String(error) }),
    );
    return () => controller.abort();
  }, [version, request, key]);

  return { state, reload: useCallback(() => setRequest((current) => current + 1), []) };
}
