/** Returns a number from 0 up to, but not including, 1. */
export type Random = () => number;

/**
 * Mulberry32, a small seeded generator. Math.random() cannot be seeded.
 *
 * Each table uses its own stream, so changing how products are made does not change every
 * customer as well.
 */
export function createRandom(seed: number, stream: number): Random {
  let state = Math.imul(seed, 0x9e3779b1) ^ Math.imul(stream, 0x85ebca6b);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function randomInt(random: Random, min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1));
}

/**
 * Picks an index from 0 to count - 1, strongly favouring low ones: the first 1% are picked
 * about 10% of the time, and the first 25% half of the time.
 *
 * Squaring is exact and identical everywhere. Math.pow, Math.log and Math.exp are avoided
 * in this folder, because the language does not define their last digits.
 */
export function skewedIndex(random: Random, count: number): number {
  const value = random();
  return Math.floor(value * value * count);
}

/** Prepares a list of [value, weight] pairs for fast repeated picking. */
export function weightedPicker<T>(entries: readonly (readonly [T, number])[]): (random: Random) => T {
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  return (random) => {
    let remaining = random() * total;
    for (const [value, weight] of entries) {
      remaining -= weight;
      if (remaining < 0) return value;
    }
    return (entries[entries.length - 1] as readonly [T, number])[0];
  };
}
