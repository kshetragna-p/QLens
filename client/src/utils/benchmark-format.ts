import type { Benchmark, Comparison, Measurement } from '../types/benchmark';

export const MEASUREMENT_NAMES: Record<Measurement, string> = {
  database: 'Database-reported time',
  application: 'Application-observed time',
};

export const MEASUREMENT_TEXT: Record<Measurement, string> = {
  database:
    'The execution time the database reports for each run. It leaves out the network, the driver and QLens, so it is the steadiest measure of the query itself.',
  application:
    'The time QLens observes from sending the query until every row has arrived. It includes the network, the driver and reading the result, as an application would see.',
};

/** Enough digits to show the difference between runs, without false precision. */
export function formatDuration(ms: number, resolutionMs = 0.001): string {
  if (resolutionMs >= 1) return `${Math.round(ms).toLocaleString('en-US')} ms`;
  if (ms === 0) return '0 ms';
  if (ms < 1) return `${ms.toFixed(3)} ms`;
  if (ms < 10) return `${ms.toFixed(2)} ms`;
  if (ms < 100) return `${ms.toFixed(1)} ms`;
  return `${Math.round(ms).toLocaleString('en-US')} ms`;
}

/** Signed, with a real minus sign, so a regression never looks like an improvement. */
export function formatSignedDuration(ms: number, resolutionMs?: number): string {
  if (ms === 0) return formatDuration(0, resolutionMs);
  return `${ms > 0 ? '+' : '\u2212'}${formatDuration(Math.abs(ms), resolutionMs)}`;
}

export function formatPercentChange(percent: number | null): string {
  if (percent === null) return 'Cannot be computed';
  if (percent === 0) return '0%';
  const digits = Math.abs(percent) < 10 ? 1 : 0;
  return `${percent > 0 ? '+' : '\u2212'}${Math.abs(percent).toFixed(digits)}%`;
}

export function formatSpeedup(speedup: number | null): string {
  if (speedup === null) return 'Cannot be computed';
  return `${speedup < 10 ? speedup.toFixed(2) : speedup.toFixed(1)}\u00d7`;
}

export function formatPValue(p: number): string {
  return p < 0.001 ? 'p < 0.001' : `p = ${p.toFixed(3)}`;
}

/** One sentence that says what the comparison found, and how sure it is. */
export function describeVerdict(comparison: Comparison): string {
  const { verdict, speedup, percentChange, significance } = comparison;
  switch (verdict) {
    case 'faster':
      return speedup === null
        ? 'After is faster: its median is below the measurement resolution.'
        : `After is ${formatSpeedup(speedup)} as fast, ${formatPercentChange(percentChange)} in median time (${formatPValue(significance.pValue)}).`;
    case 'slower':
      return `After is slower: ${formatPercentChange(percentChange)} in median time (${formatPValue(significance.pValue)}).`;
    case 'below resolution':
      return 'Both medians are below the measurement resolution, so no difference can be measured.';
    default:
      return `No clear difference: the runs overlap too much to tell them apart (${formatPValue(significance.pValue)}).`;
  }
}

export function describeProgress(benchmark: Benchmark): string {
  const { phase, completed } = benchmark.progress;
  const { warmupRuns, measuredRuns } = benchmark.config;
  switch (phase) {
    case 'checking':
      return 'Checking the database and the dataset';
    case 'profiling':
      return 'Profiling the query once, for its plan';
    case 'warmup':
      return `Warm-up run ${Math.min(completed + 1, warmupRuns)} of ${warmupRuns}`;
    case 'measuring':
      return `Measured run ${Math.min(completed - warmupRuns + 1, measuredRuns)} of ${measuredRuns}`;
    case 'fingerprinting':
      return 'Reading the result, to compare it later';
    default:
      return 'Finished';
  }
}
