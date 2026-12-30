import { readdirSync, readFileSync } from 'node:fs';
import type { PlanMode } from '../../src/types/plan.js';

export interface PlanFixture {
  name: string;
  description: string;
  mode: PlanMode;
  plan: unknown;
}

const folder = (engine: string) => new URL(`../fixtures/plans/${engine}/`, import.meta.url);

/** Real captures for PostgreSQL. Constructed from the documented format for MongoDB. */
export function loadPlanFixtures(engine: 'postgres' | 'mongodb'): PlanFixture[] {
  return readdirSync(folder(engine))
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => ({ name: file.replace('.json', ''), ...(JSON.parse(readFileSync(new URL(file, folder(engine)), 'utf8')) as Omit<PlanFixture, 'name'>) }));
}

export function loadPlanFixture(engine: 'postgres' | 'mongodb', name: string): PlanFixture {
  const fixture = loadPlanFixtures(engine).find((item) => item.name === name);
  if (!fixture) throw new Error(`No ${engine} plan fixture called ${name}`);
  return fixture;
}
