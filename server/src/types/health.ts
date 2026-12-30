// The health API contract. client/src/types/health.ts mirrors this file.
import type { DatabaseEngine } from './engine.js';

/** Connection counts reported by the driver's own pool at the time of the check. */
export interface PoolUsage {
  open: number;
  inUse: number;
  max: number;
}

export interface ConnectionProblem {
  code: string;
  message: string;
}

export type DatabaseHealth =
  | {
      status: 'up';
      engine: DatabaseEngine;
      version: string;
      database: string;
      /** Time to borrow a connection and complete one round trip. */
      latencyMs: number;
      pool: PoolUsage;
    }
  | {
      status: 'down';
      engine: DatabaseEngine;
      error: ConnectionProblem;
      pool: PoolUsage;
    };

export interface HealthReport {
  /** ok: every database is up. degraded: some are. down: none are. */
  status: 'ok' | 'degraded' | 'down';
  checkedAt: string;
  uptimeSeconds: number;
  databases: Record<DatabaseEngine, DatabaseHealth>;
}
