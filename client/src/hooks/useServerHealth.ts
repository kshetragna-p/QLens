import { useCallback, useEffect, useState } from 'react';
import { fetchHealthReport } from '../api/health';
import type { ServerState } from '../types/health';

export const POLL_INTERVAL_MS = 5000;

/** Checks the server now and then repeatedly. checkNow() restarts the cycle immediately. */
export function useServerHealth() {
  const [state, setState] = useState<ServerState>({ phase: 'checking' });
  const [cycle, setCycle] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;

    async function check() {
      let next: ServerState;
      try {
        next = { phase: 'reachable', report: await fetchHealthReport(controller.signal) };
      } catch {
        next = { phase: 'unreachable', checkedAt: new Date().toISOString() };
      }
      // The component unmounted or a newer cycle started while we were waiting.
      if (controller.signal.aborted) return;

      setState(next);
      // Schedule after the reply, not on a fixed interval, so slow checks cannot pile up.
      timer = window.setTimeout(() => void check(), POLL_INTERVAL_MS);
    }

    void check();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [cycle]);

  const checkNow = useCallback(() => setCycle((current) => current + 1), []);
  return { state, checkNow };
}
