import { MongoClient, type Document } from 'mongodb';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MONGODB_SCENARIOS } from '../../../database/mongodb/scenarios.js';
import { POSTGRES_SCENARIOS } from '../../../database/postgres/scenarios.js';
import type { Scenario } from '../../../database/scenario.js';
import { loadEnv } from '../../src/config/env.js';
import { parseMongoCommand } from '../../src/validators/mongo-command.validator.js';

// Each scenario claims that a query is slow for a reason and that an index changes its plan.
// Both claims are checked here. Creating an index needs the administrator.
const env = loadEnv();
const secret = (name: string) => process.env[name] ?? '';

function expectPlans(scenario: Scenario, before: string, after: string | undefined) {
  for (const text of scenario.before) expect(before).toContain(text);
  if (after === undefined) return;
  for (const text of scenario.after ?? []) expect(after).toContain(text);
  for (const text of scenario.gone ?? []) expect(after).not.toContain(text);
}

describe('PostgreSQL scenarios', () => {
  const client = new pg.Client({
    host: env.POSTGRES_HOST,
    port: env.POSTGRES_PORT,
    database: env.POSTGRES_DB,
    user: secret('POSTGRES_ADMIN_USER'),
    password: secret('POSTGRES_ADMIN_PASSWORD'),
    options: '-c search_path=shop,public',
  });
  beforeAll(() => client.connect());
  afterAll(() => client.end());

  async function explain(query: string): Promise<string> {
    const { rows } = await client.query<[string]>({ text: `EXPLAIN ${query}`, rowMode: 'array' });
    return rows.map(([line]) => line).join('\n');
  }

  it.each(POSTGRES_SCENARIOS.map((scenario) => [scenario.id, scenario] as const))('%s', async (_id, scenario) => {
    const before = await explain(scenario.query);
    let after: string | undefined;
    if (scenario.index) {
      // Rolled back, so the index never exists for anyone else.
      await client.query('BEGIN');
      try {
        await client.query(scenario.index);
        after = await explain(scenario.query);
      } finally {
        await client.query('ROLLBACK');
      }
    }
    expectPlans(scenario, before, after);
  });
});

describe('MongoDB scenarios', () => {
  const client = new MongoClient(`mongodb://${env.MONGO_HOST}:${env.MONGO_PORT}`, {
    auth: { username: secret('MONGO_ADMIN_USER'), password: secret('MONGO_ADMIN_PASSWORD') },
    authSource: 'admin',
    directConnection: true,
    serverSelectionTimeoutMS: env.HEALTH_TIMEOUT_MS,
  });
  const db = client.db(env.MONGO_DB);
  afterAll(() => client.close());

  async function explain(query: string): Promise<string> {
    const parsed: Document = parseMongoCommand(query);
    // The driver adds "cursor" to an aggregation by itself, but not to one inside explain.
    const command = 'aggregate' in parsed ? { ...parsed, cursor: {} } : parsed;
    const plan = await db.command({ explain: command, verbosity: 'queryPlanner' });
    // Leave out the plans MongoDB considered but did not choose, and the echoed command.
    return JSON.stringify(plan, (key, value: unknown) =>
      ['rejectedPlans', 'command', 'parsedQuery'].includes(key) ? undefined : value,
    );
  }

  it.each(MONGODB_SCENARIOS.map((scenario) => [scenario.id, scenario] as const))('%s', async (_id, scenario) => {
    const before = await explain(scenario.query);
    let after: string | undefined;
    if (scenario.index) {
      const command = JSON.parse(scenario.index) as { createIndexes: string; indexes: [{ name: string }] };
      await db.command(command);
      try {
        after = await explain(scenario.query);
      } finally {
        await db.collection(command.createIndexes).dropIndex(command.indexes[0].name);
      }
    }
    expectPlans(scenario, before, after);
  });
});
