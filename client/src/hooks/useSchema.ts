import { useEffect, useState } from 'react';
import { ApiError, fetchSchema } from '../api/databases';
import type { DatabaseEngine } from '../types/engine';
import type { DatabaseSchema } from '../types/schema';

export type SchemaState =
  | { phase: 'loading' }
  | { phase: 'ready'; schema: DatabaseSchema }
  | { phase: 'failed'; message: string };

const LOADING: SchemaState = { phase: 'loading' };

export function useSchema(engine: DatabaseEngine) {
  // Stored with the engine it belongs to, so switching engines never shows the wrong schema.
  const [loaded, setLoaded] = useState<{ engine: DatabaseEngine; state: SchemaState }>();
  // A new object starts a new request, even when nothing in it changed.
  const [request, setRequest] = useState<{ counts: 'estimated' | 'exact' }>({ counts: 'estimated' });

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      let state: SchemaState;
      try {
        state = { phase: 'ready', schema: await fetchSchema(engine, request.counts, controller.signal) };
      } catch (error) {
        state = { phase: 'failed', message: error instanceof ApiError ? error.message : String(error) };
      }
      if (!controller.signal.aborted) setLoaded({ engine, state });
    }

    void load();
    return () => controller.abort();
  }, [engine, request]);

  return {
    state: loaded?.engine === engine ? loaded.state : LOADING,
    reload: () => setRequest({ counts: 'estimated' }),
    countExactly: () => setRequest({ counts: 'exact' }),
  };
}
