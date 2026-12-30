import type { Benchmark, Comparison } from '../types/benchmark';

export interface LabelledBenchmark {
  label: 'before' | 'after' | 'benchmark';
  benchmark: Benchmark;
}

const CSV_COLUMNS = [
  'label', 'benchmark_id', 'engine', 'measurement', 'dataset', 'orders', 'database_version', 'phase', 'run',
  'duration_ms', 'planning_ms', 'shared_hit', 'shared_read', 'started_at',
] as const;

/**
 * One row per run, warm-ups included and marked, so a spreadsheet can recompute every
 * statistic. The measurement column says what each duration is: rows of different kinds
 * are never mixed in one benchmark.
 */
export function benchmarksToCsv(entries: LabelledBenchmark[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const { label, benchmark } of entries) {
    const { config, environment } = benchmark;
    for (const run of benchmark.runs) {
      lines.push(
        [
          label, benchmark.id, config.engine, config.measurement, environment.dataset?.size ?? config.dataset,
          environment.dataset?.orders ?? null, environment.databaseVersion, run.phase, run.number, run.durationMs,
          run.planningTimeMs, run.sharedHit, run.sharedRead, run.startedAt,
        ]
          .map(csvField)
          .join(','),
      );
    }
  }
  // RFC 4180 ends lines with CRLF, which Excel on Windows expects.
  return `${lines.join('\r\n')}\r\n`;
}

/** RFC 4180 quoting, and no leading = + - @, which a spreadsheet would run as a formula. */
export function csvField(value: string | number | null): string {
  if (value === null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) || safe !== safe.trim() ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Everything recorded, in one file: settings, environment, runs, plans, statistics and the comparison. */
export function benchmarkReport(entries: LabelledBenchmark[], comparison: Comparison | null, exportedAt = new Date()) {
  return {
    format: 'qlens-benchmark',
    version: 1,
    exportedAt: exportedAt.toISOString(),
    methodology: {
      statistics: 'Measured runs only. Warm-up runs are recorded but not counted.',
      standardDeviation: 'Sample standard deviation, n - 1 in the denominator.',
      percentile: 'Linear interpolation between closest ranks (Hyndman and Fan type 7, as NumPy and Excel PERCENTILE.INC).',
      percentChange: '(after - before) / before x 100, on medians. Negative is faster.',
      speedup: 'before / after, on medians. Above 1 is faster.',
      significance: 'Two-sided Mann-Whitney U test, normal approximation with tie and continuity corrections, alpha 0.05.',
      documentation: 'docs/BENCHMARKING.md',
    },
    benchmarks: Object.fromEntries(entries.map(({ label, benchmark }) => [label, benchmark])),
    comparison,
  };
}

export function exportFileName(engine: string, extension: 'csv' | 'json', at = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `qlens-benchmark-${engine}-${stamp}.${extension}`;
}

export function download(fileName: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
