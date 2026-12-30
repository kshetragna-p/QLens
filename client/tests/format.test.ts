import { describe, expect, it } from 'vitest';
import type { DatabaseEngine } from '../src/types/engine';
import type { DatabaseHealth, ServerState } from '../src/types/health';
import { describeState, formatLatency, formatUptime } from '../src/utils/format';

const pool = { open: 1, inUse: 0, max: 10 };

function health(engine: DatabaseEngine, isUp: boolean): DatabaseHealth {
  return isUp
    ? { status: 'up', engine, version: '1', database: 'd', latencyMs: 1, pool }
    : { status: 'down', engine, error: { code: 'X', message: 'x' }, pool };
}

function reachable(postgresUp: boolean, mongoUp: boolean): ServerState {
  return {
    phase: 'reachable',
    report: {
      status: 'ok',
      checkedAt: '2026-01-01T00:00:00Z',
      uptimeSeconds: 1,
      databases: { postgres: health('postgres', postgresUp), mongodb: health('mongodb', mongoUp) },
    },
  };
}

describe('describeState', () => {
  it.each([
    [reachable(true, true), 'Both databases are connected'],
    [reachable(false, true), 'PostgreSQL is not connected'],
    [reachable(true, false), 'MongoDB is not connected'],
    [reachable(false, false), 'Neither database is connected'],
    [{ phase: 'unreachable', checkedAt: '' } as const, 'The QLens server is not responding'],
  ])('case %#', (state, heading) => {
    expect(describeState(state)).toBe(heading);
  });
});

describe('formatting', () => {
  it('keeps a decimal only for small latencies', () => {
    expect(formatLatency(1.234)).toBe('1.2 ms');
    expect(formatLatency(0.432)).toBe('0.43 ms');
    expect(formatLatency(0.0312)).toBe('0.031 ms');
    expect(formatLatency(42.6)).toBe('43 ms');
  });

  it('shows the two largest units of uptime', () => {
    expect(formatUptime(9)).toBe('9 s');
    expect(formatUptime(125)).toBe('2 min 5 s');
    expect(formatUptime(3725)).toBe('1 h 2 min');
  });
});

describe('monitoring numbers', async () => {
  const { formatBytes, formatPercent, formatRate } = await import('../src/utils/format');

  it('format rates with the precision small values need', () => {
    expect(formatRate(0)).toBe('0');
    expect(formatRate(0.05)).toBe('0.050');
    expect(formatRate(2.345)).toBe('2.35');
    expect(formatRate(1234.4)).toBe('1,234');
  });

  it('format percentages and gigabytes', () => {
    expect(formatPercent(0.9876)).toBe('98.8%');
    expect(formatPercent(0.5, 0)).toBe('50%');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.00 GB');
    expect(formatBytes(5 * 1024 ** 2)).toBe('5.0 MB');
  });
});
