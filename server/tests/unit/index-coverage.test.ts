import { describe, expect, it } from 'vitest';
import { covers, supersededBy, type ComparableIndex } from '../../src/advisor/index-coverage.js';
import type { RecommendedColumn } from '../../src/types/advisor.js';

const index = (name: string, keys: string[], options: Partial<ComparableIndex> = {}): ComparableIndex => ({
  name,
  keys: keys.map((key) => ({ name: key.replace(' desc', ''), descending: key.endsWith(' desc') })),
  usable: true,
  essential: false,
  ...options,
});
const col = (name: string, role: RecommendedColumn['role'], order: 'asc' | 'desc' = 'asc'): RecommendedColumn => ({ name, role, order });

describe('does an existing index already serve a recommendation?', () => {
  it('yes, with the same keys, or with more keys after them', () => {
    expect(covers(index('i', ['a']), [col('a', 'equality')])).toBe(true);
    expect(covers(index('i', ['a', 'b', 'c']), [col('a', 'equality'), col('b', 'range')])).toBe(true);
  });

  it('yes, when equality keys are in another order', () => {
    expect(covers(index('i', ['b', 'a']), [col('a', 'equality'), col('b', 'equality')])).toBe(true);
  });

  it('no, when the keys after the equalities differ in order', () => {
    expect(covers(index('i', ['b', 'a']), [col('a', 'equality'), col('b', 'range')])).toBe(false);
    expect(covers(index('i', ['a', 'c', 'b']), [col('a', 'equality'), col('b', 'sort'), col('c', 'sort')])).toBe(false);
  });

  it('no, when the index has fewer keys or another leading key', () => {
    expect(covers(index('i', ['a']), [col('a', 'equality'), col('b', 'sort')])).toBe(false);
    expect(covers(index('i', ['b', 'a']), [col('a', 'equality')])).toBe(false);
  });

  it('for sort keys, accepts the same directions or all reversed, not a mix', () => {
    const sort = [col('x', 'sort'), col('y', 'sort', 'desc')];
    expect(covers(index('i', ['x', 'y desc']), sort)).toBe(true);
    expect(covers(index('i', ['x desc', 'y']), sort)).toBe(true);
    expect(covers(index('i', ['x', 'y']), sort)).toBe(false);
  });

  it('ignores directions of equality and range keys', () => {
    expect(covers(index('i', ['a desc', 'b desc']), [col('a', 'equality'), col('b', 'range')])).toBe(true);
  });

  it('never, for an index that cannot serve every query: partial, invalid or not a B-tree', () => {
    expect(covers(index('i', ['a'], { usable: false }), [col('a', 'equality')])).toBe(false);
  });

  it('stops at an expression key', () => {
    expect(covers({ ...index('i', []), keys: [{ name: null, descending: false }] }, [col('a', 'equality')])).toBe(false);
  });
});

describe('which existing indexes would a recommendation make redundant?', () => {
  it('those whose keys are its leading keys, except essential ones', () => {
    const candidate = [col('a', 'equality'), col('b', 'sort')];
    expect(supersededBy([index('just_a', ['a']), index('pk', ['a'], { essential: true }), index('just_b', ['b']), index('a_b', ['a', 'b'])], candidate)).toEqual(['just_a']);
  });
});
