import { describe, expect, it } from 'vitest';
import { mannWhitneyU, normalCdf, quantile, summarize } from '../../src/benchmark/statistics.js';

// Reference values from NumPy 2 (percentile, mean, std with ddof=1) and SciPy 1.18
// (mannwhitneyu, method="asymptotic", use_continuity=True).

describe('summary statistics', () => {
  const values = [12.5, 3.1, 7.7, 0.4, 9.9, 15.2, 6.6, 3.3, 8.8, 10.1, 2.2];

  it('match NumPy', () => {
    const summary = summarize(values);
    expect(summary).toMatchObject({ count: 11, minMs: 0.4, maxMs: 15.2 });
    expect(summary.meanMs).toBeCloseTo(7.254545454545454, 12);
    expect(summary.medianMs).toBe(7.7);
    expect(summary.standardDeviationMs).toBeCloseTo(4.6280370863604015, 12);
    expect(summary.p95Ms).toBeCloseTo(13.85, 12);
    expect(summary.coefficientOfVariation).toBeCloseTo(4.6280370863604015 / 7.254545454545454, 12);
  });

  it('take the mean of the two middle values as the median of an even count', () => {
    expect(summarize([4, 1, 3, 2]).medianMs).toBe(2.5);
  });

  it('handle a single run: no standard deviation, every quantile is that run', () => {
    expect(summarize([5])).toMatchObject({ medianMs: 5, p95Ms: 5, standardDeviationMs: null, coefficientOfVariation: null });
  });

  it('handle runs of 0 ms, below the resolution', () => {
    expect(summarize([0, 0, 0, 1])).toMatchObject({ medianMs: 0, meanMs: 0.25, minMs: 0, p95Ms: expect.closeTo(0.85, 12) as number });
    expect(summarize([0, 0, 0]).coefficientOfVariation).toBeNull();
  });

  it('refuse nothing, negative or not-a-number durations', () => {
    expect(() => summarize([])).toThrow();
    expect(() => summarize([1, -1])).toThrow();
    expect(() => summarize([1, Number.NaN])).toThrow();
  });
});

describe('quantile, type 7', () => {
  it.each([
    [[1, 2], 0.95, 1.95],
    [[1, 2, 3, 4, 5], 0.5, 3],
    [[1, 2, 3, 4, 5], 0.95, 4.8],
    [[1, 2, 3, 4, 5], 0, 1],
    [[1, 2, 3, 4, 5], 1, 5],
    [[10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 0.95, 95.5],
  ])('of %j at %d is %d', (sorted, p, expected) => {
    expect(quantile(sorted, p)).toBeCloseTo(expected, 12);
  });

  it('refuses p outside 0 to 1', () => {
    expect(() => quantile([1], 1.5)).toThrow();
  });
});

describe('Mann-Whitney U', () => {
  it.each([
    ['clearly different', [3.1, 2.9, 3.4, 3.0, 3.3, 2.8, 3.2, 3.6, 3.0, 2.9], [1.2, 1.4, 1.1, 1.3, 1.6, 1.2, 1.0, 1.5, 1.3, 1.4], 100, 0.00017761066068896375],
    ['with ties', [1, 1, 2, 2, 3, 3, 4, 4], [2, 2, 3, 3, 4, 4, 5, 5], 18, 0.14639909928296396],
    ['overlapping, unequal sizes', [10.2, 11.5, 9.8, 10.9, 12.1, 10.4], [10.0, 11.9, 10.6, 9.7, 11.2, 10.8, 10.1], 25, 0.6170750774519738],
    ['mostly zeros', [0, 0, 0, 1, 0, 0, 1, 0], [0, 0, 0, 0, 0, 0, 0, 0], 40, 0.1699515583739133],
  ])('matches SciPy: %s', (_label, before, after, u, pValue) => {
    const result = mannWhitneyU(before, after);
    expect(result.u).toBe(u);
    expect(result.pValue).toBeCloseTo(pValue, 6);
  });

  it('gives p = 1 when every run took the same time', () => {
    expect(mannWhitneyU([0, 0, 0], [0, 0, 0]).pValue).toBe(1);
  });

  it('uses an accurate normal distribution function', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1.959963984540054)).toBeCloseTo(0.975, 6);
    expect(normalCdf(-3)).toBeCloseTo(0.0013498980316301, 7);
  });
});
