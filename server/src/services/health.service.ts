import type { DatabaseAdapter } from '../adapters/database-adapter.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { DatabaseHealth, HealthReport } from '../types/health.js';

export type DatabaseAdapters = Record<DatabaseEngine, DatabaseAdapter>;

export class HealthService {
  constructor(private readonly adapters: DatabaseAdapters) {}

  checkDatabase(engine: DatabaseEngine): Promise<DatabaseHealth> {
    return this.adapters[engine].checkHealth();
  }

  async checkAll(): Promise<HealthReport> {
    // Run together, so one slow database does not delay the other's result.
    const [postgres, mongodb] = await Promise.all([
      this.adapters.postgres.checkHealth(),
      this.adapters.mongodb.checkHealth(),
    ]);

    return {
      status: summarise([postgres, mongodb]),
      checkedAt: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      databases: { postgres, mongodb },
    };
  }
}

function summarise(results: DatabaseHealth[]): HealthReport['status'] {
  const up = results.filter((result) => result.status === 'up').length;
  if (up === results.length) return 'ok';
  return up === 0 ? 'down' : 'degraded';
}
