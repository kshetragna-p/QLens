import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useServerHealth } from '../hooks/useServerHealth';
import type { DatabaseEngine } from '../types/engine';
import type { ServerState } from '../types/health';

export type DatabaseStatus = 'up' | 'down' | 'unknown';

/** Whether a database is connected, from the last health check. Unknown while checking. */
export function databaseStatus(state: ServerState, engine: DatabaseEngine): DatabaseStatus {
  if (state.phase === 'checking') return 'unknown';
  if (state.phase === 'unreachable') return 'down';
  return state.report.databases[engine].status;
}

interface HealthValue {
  health: ServerState;
  checkNow: () => void;
}

// Two contexts, because the full report changes on every check (latency, time) while the
// up-or-down status rarely does. Most of the page needs only the status, so it re-renders
// when a database comes or goes, not every five seconds.
const HealthContext = createContext<HealthValue | null>(null);
const StatusContext = createContext<Record<DatabaseEngine, DatabaseStatus>>({ postgres: 'unknown', mongodb: 'unknown' });

export function HealthProvider({ children }: { children: ReactNode }) {
  const { state, checkNow } = useServerHealth();
  const postgres = databaseStatus(state, 'postgres');
  const mongodb = databaseStatus(state, 'mongodb');
  const statuses = useMemo(() => ({ postgres, mongodb }), [postgres, mongodb]);
  const value = useMemo(() => ({ health: state, checkNow }), [state, checkNow]);
  return (
    <HealthContext value={value}>
      <StatusContext value={statuses}>{children}</StatusContext>
    </HealthContext>
  );
}

/** The last health report. Re-renders on every check: use it only where its details show. */
export function useHealth(): HealthValue {
  const value = useContext(HealthContext);
  if (!value) throw new Error('useHealth must be used inside HealthProvider');
  return value;
}

/** Whether each database is up. Re-renders only when that changes. */
export function useDatabaseStatus(): Record<DatabaseEngine, DatabaseStatus> {
  return useContext(StatusContext);
}
