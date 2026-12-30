import { describe, expect, it } from 'vitest';
import { parseArguments } from '../../dataset/arguments.js';

describe('parseArguments', () => {
  it('seeds the small dataset into both databases by default', () => {
    expect(parseArguments(['seed'])).toMatchObject({
      command: 'seed',
      engines: ['postgres', 'mongodb'],
      request: { sizeName: 'small', seed: 42, size: { orders: 10_000 } },
    });
  });

  it('accepts words in any order', () => {
    expect(parseArguments(['seed', 'seed=7', 'mongodb', 'large'])).toMatchObject({
      engines: ['mongodb'],
      request: { sizeName: 'large', seed: 7 },
    });
  });

  it.each([[['drop']], [[]], [['seed', 'huge']], [['seed', 'seed=x']], [['reset', 'large']]])(
    'rejects %j and shows how to use it',
    (words) => {
      expect(() => parseArguments(words)).toThrow(/Usage/);
    },
  );
});
