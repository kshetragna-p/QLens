import { describe, expect, it } from 'vitest';
import type { Benchmark } from '../src/types/benchmark';
import { benchmarkReport, benchmarksToCsv, csvField, exportFileName } from '../src/utils/benchmark-export';

const benchmark = {
  id: 'b1',
  status: 'done',
  config: { engine: 'postgres', query: 'SELECT 1', measurement: 'database', warmupRuns: 1, measuredRuns: 2, timeoutMs: 1000, dataset: 'small' },
  environment: { databaseVersion: '17.12', dataset: { size: 'small', orders: 10000 }, indexes: [], startedAt: '', finishedAt: '' },
  runs: [
    { number: 1, phase: 'warmup', durationMs: 0.5, startedAt: '2026-12-22T10:00:00.000Z', planningTimeMs: 0.1, sharedHit: 90, sharedRead: 2 },
    { number: 1, phase: 'measured', durationMs: 0.359, startedAt: '2026-12-22T10:00:01.000Z', planningTimeMs: 0.1, sharedHit: 92, sharedRead: 0 },
    { number: 2, phase: 'measured', durationMs: 0, startedAt: '2026-12-22T10:00:02.000Z', planningTimeMs: null, sharedHit: null, sharedRead: null },
  ],
} as unknown as Benchmark;

describe('CSV export', () => {
  it('writes one row per run, warm-ups marked, with what each duration measures', () => {
    const lines = benchmarksToCsv([{ label: 'before', benchmark }]).split('\r\n');
    expect(lines[0]).toBe('label,benchmark_id,engine,measurement,dataset,orders,database_version,phase,run,duration_ms,planning_ms,shared_hit,shared_read,started_at');
    expect(lines[1]).toBe('before,b1,postgres,database,small,10000,17.12,warmup,1,0.5,0.1,90,2,2026-12-22T10:00:00.000Z');
    expect(lines[3]).toBe('before,b1,postgres,database,small,10000,17.12,measured,2,0,,,,2026-12-22T10:00:02.000Z');
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe('');
  });

  it('quotes fields as RFC 4180 says, and defuses spreadsheet formulas', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
    expect(csvField('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvField('-1')).toBe("'-1");
    expect(csvField(-1)).toBe('-1');
    expect(csvField(null)).toBe('');
    expect(csvField(Number.NaN)).toBe('');
  });
});

describe('JSON export', () => {
  it('keeps the benchmarks by label, the comparison and the method', () => {
    const report = benchmarkReport([{ label: 'before', benchmark }], null, new Date('2026-12-22T10:00:00Z'));
    expect(report).toMatchObject({ format: 'qlens-benchmark', version: 1, exportedAt: '2026-12-22T10:00:00.000Z', benchmarks: { before: benchmark }, comparison: null });
    expect(report.methodology.percentile).toContain('type 7');
  });

  it('names files by engine and local time', () => {
    expect(exportFileName('postgres', 'csv', new Date(2026, 11, 22, 9, 5))).toBe('qlens-benchmark-postgres-20261222-0905.csv');
  });
});
