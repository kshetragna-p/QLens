/**
 * Summary statistics for benchmark runs. Every formula is documented in BENCHMARKING.md and
 * checked against reference values in the unit tests.
 */
export interface Summary {
  count: number;
  minMs: number;
  maxMs: number;
  meanMs: number;
  medianMs: number;
  /** Sample standard deviation (n - 1 in the denominator). Null for a single run. */
  standardDeviationMs: number | null;
  /** Standard deviation divided by the mean. Null when the mean is 0 or the deviation unknown. */
  coefficientOfVariation: number | null;
  /** Linear interpolation between order statistics (Hyndman and Fan type 7). */
  p95Ms: number;
}

export function summarize(samples: readonly number[]): Summary {
  if (samples.length === 0) throw new Error('No samples to summarize');
  if (samples.some((value) => !Number.isFinite(value) || value < 0)) throw new Error('Durations must be finite and not negative');
  const sorted = [...samples].sort((a, b) => a - b);
  const count = sorted.length;
  const meanMs = sorted.reduce((sum, value) => sum + value, 0) / count;
  const standardDeviationMs =
    count > 1 ? Math.sqrt(sorted.reduce((sum, value) => sum + (value - meanMs) ** 2, 0) / (count - 1)) : null;
  return {
    count,
    minMs: sorted[0] as number,
    maxMs: sorted[count - 1] as number,
    meanMs,
    medianMs: quantile(sorted, 0.5),
    standardDeviationMs,
    coefficientOfVariation: standardDeviationMs !== null && meanMs > 0 ? standardDeviationMs / meanMs : null,
    p95Ms: quantile(sorted, 0.95),
  };
}

/**
 * The p-quantile of sorted values: h = (n - 1) p, then interpolate between the values at
 * floor(h) and floor(h) + 1. This is the default of NumPy, R (type 7) and Excel's
 * PERCENTILE.INC, so results can be checked with any of them. For p = 0.5 it is the usual
 * median, the mean of the two middle values when n is even.
 */
export function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) throw new Error('No values');
  if (p < 0 || p > 1) throw new Error('p must be between 0 and 1');
  const h = (sorted.length - 1) * p;
  const lower = Math.floor(h);
  const below = sorted[lower] as number;
  const above = sorted[Math.min(lower + 1, sorted.length - 1)] as number;
  return below + (h - lower) * (above - below);
}

export interface RankTest {
  test: 'Mann-Whitney U';
  /** U for the "before" sample. */
  u: number;
  z: number;
  /** Two-sided, from the normal approximation with tie and continuity corrections. */
  pValue: number;
}

/**
 * The Mann-Whitney U test asks whether one set of runs tends to be larger than the other,
 * without assuming that run times follow a normal distribution, which they rarely do: they
 * have a floor and occasional slow outliers. Matches scipy.stats.mannwhitneyu with
 * method="asymptotic" and use_continuity=True.
 */
export function mannWhitneyU(before: readonly number[], after: readonly number[]): RankTest {
  const n1 = before.length;
  const n2 = after.length;
  if (n1 === 0 || n2 === 0) throw new Error('Both samples need values');
  const combined = [...before.map((value) => ({ value, first: true })), ...after.map((value) => ({ value, first: false }))].sort(
    (a, b) => a.value - b.value,
  );

  // Tied values share the mean of the ranks they span.
  let rankSumFirst = 0;
  let tieTerm = 0;
  for (let start = 0; start < combined.length; ) {
    let end = start;
    while (end + 1 < combined.length && combined[end + 1]?.value === combined[start]?.value) end += 1;
    const ties = end - start + 1;
    const rank = (start + end) / 2 + 1;
    for (let index = start; index <= end; index += 1) if (combined[index]?.first) rankSumFirst += rank;
    tieTerm += ties ** 3 - ties;
    start = end + 1;
  }

  const n = n1 + n2;
  const u = rankSumFirst - (n1 * (n1 + 1)) / 2;
  const mean = (n1 * n2) / 2;
  const variance = ((n1 * n2) / 12) * (n + 1 - tieTerm / (n * (n - 1)));
  if (variance <= 0) return { test: 'Mann-Whitney U', u, z: 0, pValue: 1 };
  const z = Math.max(Math.abs(u - mean) - 0.5, 0) / Math.sqrt(variance);
  return { test: 'Mann-Whitney U', u, z, pValue: Math.min(1, 2 * (1 - normalCdf(z))) };
}

/** Standard normal distribution function, from the complementary error function. */
export function normalCdf(z: number): number {
  return 1 - 0.5 * erfc(z / Math.SQRT2);
}

/**
 * erfc by the Chebyshev fit in Numerical Recipes (erfcc), accurate to 1.2e-7 everywhere,
 * which is far more than a p-value needs.
 */
function erfc(x: number): number {
  const t = 1 / (1 + 0.5 * Math.abs(x));
  const y =
    t *
    Math.exp(
      -x * x -
        1.26551223 +
        t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? y : 2 - y;
}
