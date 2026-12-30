import type { RecommendedColumn } from '../types/advisor.js';
import type { MongoIndex, PostgresIndex } from '../types/schema.js';

/** An existing index, reduced to what matters for comparing it with a recommendation. */
export interface ComparableIndex {
  name: string;
  /** The searchable keys, in order. A null name is an expression. */
  keys: { name: string | null; descending: boolean }[];
  /** A plain, complete, valid B-tree that can serve any query on its leading keys. */
  usable: boolean;
  /** Backs a primary key or unique constraint, or is unique. Never suggested for removal. */
  essential: boolean;
}

export function comparablePostgresIndex(index: PostgresIndex): ComparableIndex {
  return {
    name: index.name,
    keys: index.keyColumns.map(({ column, descending }) => ({ name: column, descending })),
    usable: index.method === 'btree' && index.valid && !index.partial,
    essential: index.primary || index.unique || index.constraint,
  };
}

export function comparableMongoIndex(index: MongoIndex): ComparableIndex {
  const keys = Object.entries(index.keys).map(([name, direction]) => ({ name, direction }));
  return {
    name: index.name,
    keys: keys.map(({ name, direction }) => ({ name, descending: direction === -1 })),
    // Text, hashed and geospatial keys have values like "text" instead of 1 or -1. A sparse
    // index leaves out documents without the field, so it cannot serve every query.
    usable: keys.every(({ direction }) => direction === 1 || direction === -1) && !index.partial && !index.sparse,
    essential: index.unique || index.name === '_id_',
  };
}

/**
 * Whether an index already serves everything a recommendation would.
 *
 * Equality keys come first in a recommendation, and their order among themselves does not
 * matter: (a, b) serves a = 1 AND b = 2 as well as (b, a) does. After them the order must be
 * the same. For sort keys the direction matters too, but an index can be read backwards, so
 * (x, y) serves ORDER BY x DESC, y DESC, but not ORDER BY x, y DESC.
 */
export function covers(index: ComparableIndex, candidate: readonly RecommendedColumn[]): boolean {
  if (!index.usable || index.keys.length < candidate.length) return false;
  const equalityCount = leadingEqualityCount(candidate);

  const leading = new Set(index.keys.slice(0, equalityCount).map(({ name }) => name));
  if (!candidate.slice(0, equalityCount).every(({ name }) => leading.has(name))) return false;
  for (let position = equalityCount; position < candidate.length; position += 1) {
    if (index.keys[position]?.name !== candidate[position]?.name) return false;
  }

  const flips = candidate.flatMap((column, position) =>
    column.role === 'sort' ? [(index.keys[position]?.descending ?? false) !== (column.order === 'desc')] : [],
  );
  return flips.every((flip) => flip === flips[0]);
}

/** Existing indexes that a recommendation extends: their keys are its leading keys. */
export function supersededBy(indexes: readonly ComparableIndex[], candidate: readonly RecommendedColumn[]): string[] {
  return indexes
    .filter(
      (index) =>
        !index.essential &&
        index.keys.length < candidate.length &&
        covers(index, candidate.slice(0, index.keys.length)),
    )
    .map(({ name }) => name);
}

export function findCovering(indexes: readonly ComparableIndex[], candidate: readonly RecommendedColumn[]): ComparableIndex | undefined {
  return indexes.find((index) => covers(index, candidate));
}

function leadingEqualityCount(candidate: readonly RecommendedColumn[]): number {
  const position = candidate.findIndex(({ role }) => role !== 'equality' && role !== 'join');
  return position === -1 ? candidate.length : position;
}
