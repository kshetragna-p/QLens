import { describe, expect, it } from 'vitest';
import type { Comparison } from '../src/types/benchmark';
import {
  describeVerdict,
  formatDuration,
  formatPercentChange,
  formatPValue,
  formatSignedDuration,
  formatSpeedup,
} from '../src/utils/benchmark-format';

describe('formatting benchmark numbers', () => {
  it.each([
    [0, '0 ms'],
    [0.0084, '0.008 ms'],
    [0.359, '0.359 ms'],
    [4.567, '4.57 ms'],
    [45.67, '45.7 ms'],
    [1234.5, '1,235 ms'],
  ])('shows %d ms as %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });

  it('shows whole milliseconds when that is the resolution', () => {
    expect(formatDuration(3, 1)).toBe('3 ms');
    expect(formatDuration(0, 1)).toBe('0 ms');
  });

  it('signs differences and changes with a real minus sign', () => {
    expect(formatSignedDuration(-0.351)).toBe('\u22120.351 ms');
    expect(formatSignedDuration(1)).toBe('+1.00 ms');
    expect(formatSignedDuration(0)).toBe('0 ms');
    expect(formatPercentChange(-97.77)).toBe('\u221298%');
    expect(formatPercentChange(4.25)).toBe('+4.3%');
    expect(formatPercentChange(0)).toBe('0%');
    expect(formatPercentChange(null)).toBe('Cannot be computed');
  });

  it('shows speedups and p-values', () => {
    expect(formatSpeedup(44.875)).toBe('44.9\u00d7');
    expect(formatSpeedup(0.6716)).toBe('0.67\u00d7');
    expect(formatSpeedup(null)).toBe('Cannot be computed');
    expect(formatPValue(5.9e-8)).toBe('p < 0.001');
    expect(formatPValue(0.617)).toBe('p = 0.617');
  });
});

describe('the verdict sentence', () => {
  const base = {
    speedup: 2,
    percentChange: -50,
    significance: { test: 'Mann-Whitney U', u: 100, z: 3.7, pValue: 0.0002, alpha: 0.05 },
  } as unknown as Comparison;

  it.each([
    ['faster', 'After is 2.00\u00d7 as fast, \u221250% in median time (p < 0.001).'],
    ['slower', 'After is slower'],
    ['no clear difference', 'No clear difference'],
    ['below resolution', 'below the measurement resolution'],
  ] as const)('for %s', (verdict, text) => {
    expect(describeVerdict({ ...base, verdict })).toContain(text);
  });

  it('does not invent a speedup when the after median is 0', () => {
    expect(describeVerdict({ ...base, verdict: 'faster', speedup: null })).toBe('After is faster: its median is below the measurement resolution.');
  });
});
