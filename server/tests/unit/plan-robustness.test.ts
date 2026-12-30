import { describe, expect, it } from 'vitest';
import { readPlan } from '../../src/plans/read-plan.js';
import { loadPlanFixtures } from '../helpers/plan-fixtures.js';

/** Deletes or replaces fields at random, with a fixed seed so that failures repeat. */
function damage(value: unknown, random: () => number): unknown {
  if (Array.isArray(value)) return value.filter(() => random() > 0.15).map((item) => damage(item, random));
  if (typeof value !== 'object' || value === null) return random() < 0.1 ? 'unexpected' : value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const roll = random();
    if (roll < 0.15) continue;
    result[key] = roll < 0.2 ? null : damage(child, random);
  }
  return result;
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => ((state = (state * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
}

describe.each(['postgres', 'mongodb'] as const)('%s plans with missing or odd fields', (engine) => {
  it('never throw, and always keep the raw output', () => {
    const random = seeded(7);
    for (const { plan, mode } of loadPlanFixtures(engine)) {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const damaged = damage(plan, random);
        const result = readPlan(engine, damaged, mode);
        expect(result.raw).toBe(damaged);
        expect(result.nodes.length).toBeGreaterThan(0);
      }
    }
  });

  it.each([null, 42, 'text', [], {}, [{}]])('turns %j into a one-node plan that says so', (raw) => {
    const result = readPlan(engine, raw, 'actual');
    expect(result.nodes).toHaveLength(1);
    if (engine === 'postgres') expect(result.diagnostics[0]?.code).toBe('PLAN_UNREADABLE');
  });
});
