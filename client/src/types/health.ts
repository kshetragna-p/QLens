// Mirrors server/src/types/health.ts. Change both together.

import type { DatabaseEngine } from './engine';

export interface PoolUsage {
  open: number;
  inUse: number;
  max: number;
}

export type DatabaseHealth =
  | {
      status: 'up';
      engine: DatabaseEngine;
      version: string;
      database: string;
      latencyMs: number;
      pool: PoolUsage;
    }
  | {
      status: 'down';
      engine: DatabaseEngine;
      error: { code: string; message: string };
      pool: PoolUsage;
    };

export interface HealthReport {
  status: 'ok' | 'degraded' | 'down';
  checkedAt: string;
  uptimeSeconds: number;
  databases: Record<DatabaseEngine, DatabaseHealth>;
}

/** What the page knows about the server. A failed check never keeps showing old results. */
export type ServerState =
  | { phase: 'checking' }
  | { phase: 'reachable'; report: HealthReport }
  | { phase: 'unreachable'; checkedAt: string };
