import type { DatabaseEngine } from '../types/engine';
import type { ServerState } from '../types/health';

export const ENGINE_NAMES: Record<DatabaseEngine, string> = {
  postgres: 'PostgreSQL',
  mongodb: 'MongoDB',
};

export function formatLatency(ms: number): string {
  // Index lookups take hundredths of a millisecond; one decimal would show them as 0.0.
  if (ms < 0.1) return `${ms.toFixed(3)} ms`;
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

export function formatCount(count: number): string {
  return Math.round(count).toLocaleString('en-US');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** A rate per second, with as many decimals as small values need. */
export function formatRate(perSecond: number): string {
  if (perSecond === 0) return '0';
  if (perSecond < 0.1) return perSecond.toFixed(3);
  if (perSecond < 10) return perSecond.toFixed(2);
  return Math.round(perSecond).toLocaleString('en-US');
}

export function formatPercent(ratio: number, digits = 1): string {
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function formatUptime(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString();
}

/** The page heading: the one thing a reader needs to know. */
export function describeState(state: ServerState): string {
  if (state.phase === 'checking') return 'Checking connections';
  if (state.phase === 'unreachable') return 'The QLens server is not responding';

  const down = Object.values(state.report.databases).filter(({ status }) => status === 'down');
  const [first] = down;
  if (!first) return 'Both databases are connected';
  return down.length === 1
    ? `${ENGINE_NAMES[first.engine]} is not connected`
    : 'Neither database is connected';
}
