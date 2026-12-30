import { readFileSync } from 'node:fs';
import { advisePostgres } from '../../src/advisor/postgres-advisor.js';
import { analyzePostgresQuery } from '../../src/advisor/postgres-query-analysis.js';
import { parsePostgresPlan } from '../../src/plans/postgres-plan-parser.js';
import type { PlanMode } from '../../src/types/plan.js';
import type { PostgresTable } from '../../src/types/schema.js';

export interface PostgresCase {
  name: string;
  description: string;
  sql: string;
  setup?: string[];
  tables: PostgresTable[];
  plans: Record<PlanMode, unknown>;
}

/** Real plans and catalog metadata from PostgreSQL. capture-postgres.ts beside the file makes them. */
const data = JSON.parse(readFileSync(new URL('../fixtures/advisor/postgres-cases.json', import.meta.url), 'utf8')) as { cases: PostgresCase[] };

export function postgresCase(name: string): PostgresCase {
  const found = data.cases.find((item) => item.name === name);
  if (!found) throw new Error(`No advisor fixture called ${name}`);
  return found;
}

export const postgresCases = () => data.cases;

export async function advise(name: string, mode: PlanMode = 'actual', change?: (tables: PostgresTable[]) => PostgresTable[]) {
  const item = postgresCase(name);
  const tables = change ? change(structuredClone(item.tables)) : item.tables;
  const plan = parsePostgresPlan(item.plans[mode], mode);
  return advisePostgres(await analyzePostgresQuery(item.sql, tables), plan);
}
