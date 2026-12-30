import type { DatabaseAdapter } from '../../src/adapters/database-adapter.js';
import type { DatabaseEngine } from '../../src/types/engine.js';
import type { DatabaseHealth } from '../../src/types/health.js';

const pool = { open: 1, inUse: 0, max: 10 };

export function up(engine: DatabaseEngine): DatabaseHealth {
  return { status: 'up', engine, version: '0.0-fake', database: 'fake', latencyMs: 1, pool };
}

export function down(engine: DatabaseEngine): DatabaseHealth {
  return { status: 'down', engine, error: { code: 'ECONNREFUSED', message: 'refused' }, pool };
}

export function fakeAdapter(health: DatabaseHealth): DatabaseAdapter {
  return {
    engine: health.engine,
    checkHealth: () => Promise.resolve(health),
    close: () => Promise.resolve(),
  };
}
