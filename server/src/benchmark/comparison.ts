import type { Benchmark, Comparison, Equivalence, IndexSnapshot, ResultFingerprint } from '../types/benchmark.js';
import type { ExecutionPlan } from '../types/plan.js';
import { AppError } from '../utils/app-error.js';
import { mannWhitneyU } from './statistics.js';

export const SIGNIFICANCE_LEVEL = 0.05;

/** Settings that must match, or the two benchmarks did not measure the same thing. */
export function comparabilityProblems(before: Benchmark, after: Benchmark): string[] {
  const problems: string[] = [];
  if (before.status !== 'done' || after.status !== 'done') problems.push('Both benchmarks must have finished.');
  const same = (label: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`${label} differs: ${String(a)} before, ${String(b)} after.`);
  };
  same('The database', before.config.engine, after.config.engine);
  same('The measurement', before.config.measurement, after.config.measurement);
  same('The number of warm-up runs', before.config.warmupRuns, after.config.warmupRuns);
  same('The number of measured runs', before.config.measuredRuns, after.config.measuredRuns);
  same('The time limit per run', before.config.timeoutMs, after.config.timeoutMs);
  same('The dataset', before.environment.dataset?.orders, after.environment.dataset?.orders);
  same('The database version', before.environment.databaseVersion, after.environment.databaseVersion);
  return problems;
}

/**
 * Compares the median durations of two benchmarks. The median is used because a few slow
 * runs, from a background task or a cache miss, would pull the mean up.
 */
export function compareBenchmarks(before: Benchmark, after: Benchmark): Comparison {
  const problems = comparabilityProblems(before, after);
  if (problems.length > 0) throw new AppError(400, 'NOT_COMPARABLE', `These benchmarks cannot be compared. ${problems.join(' ')}`);
  const beforeRuns = measured(before);
  const afterRuns = measured(after);
  const medianBeforeMs = before.statistics?.medianMs ?? 0;
  const medianAfterMs = after.statistics?.medianMs ?? 0;
  const resolution = Math.max(before.resolutionMs, after.resolutionMs);
  const notes: string[] = [];

  const differenceMs = medianAfterMs - medianBeforeMs;
  const percentChange = medianBeforeMs > 0 ? (differenceMs / medianBeforeMs) * 100 : null;
  const speedup = medianAfterMs > 0 ? medianBeforeMs / medianAfterMs : null;
  if (percentChange === null) notes.push(`The median before is 0 ms at a resolution of ${resolution} ms, so a percentage change cannot be computed.`);
  if (speedup === null) notes.push(`The median after is 0 ms at a resolution of ${resolution} ms, so a speedup ratio cannot be computed.`);

  const smallest = Math.min(medianBeforeMs, medianAfterMs);
  if (smallest > 0 && smallest < resolution * 10) {
    notes.push(`A median of ${smallest} ms is within 10 steps of the ${resolution} ms resolution, so its ratio to the other is coarse.`);
  }

  const test = mannWhitneyU(beforeRuns, afterRuns);
  const distinguishable = test.pValue < SIGNIFICANCE_LEVEL;
  let verdict: Comparison['verdict'];
  if (medianBeforeMs === 0 && medianAfterMs === 0) verdict = 'below resolution';
  else if (!distinguishable || differenceMs === 0) verdict = 'no clear difference';
  else verdict = differenceMs < 0 ? 'faster' : 'slower';
  if (beforeRuns.length < 8 || afterRuns.length < 8) {
    notes.push('With fewer than 8 runs on either side, the normal approximation behind the p-value is rough.');
  }

  return {
    beforeId: before.id,
    afterId: after.id,
    measurement: before.config.measurement,
    queryChanged: normalize(before.config.query) !== normalize(after.config.query),
    medianBeforeMs,
    medianAfterMs,
    differenceMs,
    percentChange,
    speedup,
    verdict,
    significance: { ...test, alpha: SIGNIFICANCE_LEVEL },
    notes,
    plan: diffOperations(before.plan, after.plan),
    work: { before: before.work, after: after.work },
    indexes: diffIndexes(before.environment.indexes, after.environment.indexes),
    equivalence: compareResults(before.fingerprint, after.fingerprint),
  };
}

const measured = (benchmark: Benchmark) => benchmark.runs.filter(({ phase }) => phase === 'measured').map(({ durationMs }) => durationMs);
const normalize = (query: string) => query.trim().replace(/\s+/g, ' ');

/** Each step as "operation using index on relation". Steps are compared as multisets. */
export function planOperations(plan: ExecutionPlan | null): string[] {
  return (plan?.nodes ?? []).map(({ operation, index, relation }) =>
    [operation, index && `using ${index}`, relation && `on ${relation}`].filter(Boolean).join(' '),
  );
}

export function diffOperations(before: ExecutionPlan | null, after: ExecutionPlan | null): Comparison['plan'] {
  const remaining = [...planOperations(after)];
  const removed: string[] = [];
  const unchanged: string[] = [];
  for (const operation of planOperations(before)) {
    const position = remaining.indexOf(operation);
    if (position === -1) removed.push(operation);
    else {
      unchanged.push(operation);
      remaining.splice(position, 1);
    }
  }
  return { removed, added: remaining, unchanged };
}

function diffIndexes(before: IndexSnapshot[], after: IndexSnapshot[]): Comparison['indexes'] {
  const key = ({ target, name }: IndexSnapshot) => `${target}/${name}`;
  const beforeKeys = new Set(before.map(key));
  const afterKeys = new Set(after.map(key));
  return { added: after.filter((index) => !beforeKeys.has(key(index))), removed: before.filter((index) => !afterKeys.has(key(index))) };
}

/** Result equivalence from the fingerprints taken at each benchmark. */
export function compareResults(before: ResultFingerprint | null, after: ResultFingerprint | null): Equivalence {
  if (!before || !after) return { status: 'unverified', detail: 'A result could not be read to compare.' };
  if (before.truncated || after.truncated) {
    return { status: 'unverified', detail: 'A result was larger than QLens reads for a comparison, so equivalence was not checked.' };
  }
  if (JSON.stringify(before.columns) !== JSON.stringify(after.columns)) {
    return { status: 'different', detail: `The columns differ: ${before.columns?.join(', ')} before, ${after.columns?.join(', ')} after.` };
  }
  if (before.rowCount !== after.rowCount) {
    return { status: 'different', detail: `${before.rowCount} rows before, ${after.rowCount} after.` };
  }
  if (before.orderedHash === after.orderedHash) return { status: 'identical', detail: `The same ${before.rowCount} rows, in the same order.` };
  if (before.unorderedHash === after.unorderedHash) {
    return {
      status: 'same-rows-different-order',
      detail: 'The same rows in another order. That is fine unless the query has an ORDER BY whose order matters.',
    };
  }
  return {
    status: 'different',
    detail: `The same number of rows, but not the same rows. With ORDER BY ... LIMIT on a column with ties, another plan can legitimately return different rows.`,
  };
}
