import { describe, expect, it } from 'vitest';
import { toStringIndex } from '../src/utils/position';

describe('toStringIndex', () => {
  it('converts from counting at 1 to counting at 0', () => {
    expect(toStringIndex('SELECT * FORM t', 10)).toBe(9);
  });

  it('allows for characters that JavaScript stores as two units', () => {
    const text = "SELECT '🙂' FORM t";
    expect(text.slice(toStringIndex(text, 12))).toBe('FORM t');
  });
});
