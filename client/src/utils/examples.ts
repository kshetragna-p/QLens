import { MONGODB_SCENARIOS } from '../../../database/mongodb/scenarios';
import { POSTGRES_SCENARIOS } from '../../../database/postgres/scenarios';
import type { Scenario } from '../../../database/scenario';
import type { DatabaseEngine } from '../types/engine';

/** The workbench examples are the tested performance scenarios, kept in one place. */
export const EXAMPLES: Record<DatabaseEngine, Scenario[]> = {
  postgres: POSTGRES_SCENARIOS,
  mongodb: MONGODB_SCENARIOS,
};

export function firstRowsQuery(engine: DatabaseEngine, name: string): string {
  if (engine === 'postgres') return `SELECT *\nFROM ${name};`;
  return JSON.stringify({ find: name, filter: {} }, null, 2);
}
