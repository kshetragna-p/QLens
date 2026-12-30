import { createHash } from 'node:crypto';
import { DEMO_POSTGRES_SCHEMA } from '../config/demo-dataset.js';
import type { IndexColumnSpec, IndexSpec } from '../types/advisor.js';
import type { DatabaseEngine } from '../types/engine.js';
import { AppError } from '../utils/app-error.js';

/** Every index QLens creates starts with this. Nothing else can be dropped from the page. */
export const MANAGED_PREFIX = 'qlens_';
/** Written as the PostgreSQL index comment, as a second, independent marker. */
export const MANAGED_COMMENT = 'Created by QLens. Safe to drop.';
/** The only PostgreSQL schema the controls work on. */
export const DEMO_SCHEMA = DEMO_POSTGRES_SCHEMA;
export const MAX_INDEX_COLUMNS = 4;

// Stricter than either database requires. PostgreSQL: lower-case names that never need
// quoting rules to be right. MongoDB: plain field names, joined by dots for embedded fields.
const POSTGRES_IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const MONGO_SEGMENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function isPostgresIdentifier(name: string): boolean {
  return POSTGRES_IDENTIFIER.test(name);
}

export function isMongoFieldPath(path: string): boolean {
  const segments = path.split('.');
  return segments.length <= 5 && segments.every((segment) => MONGO_SEGMENT.test(segment));
}

export function isMongoCollectionName(name: string): boolean {
  return MONGO_SEGMENT.test(name);
}

/** Checks the shape of a spec. Whether the table and columns exist is checked against the catalog. */
export function checkSpecShape(spec: IndexSpec): void {
  const valid = spec.engine === 'postgres' ? isPostgresIdentifier : isMongoFieldPath;
  const validTarget = spec.engine === 'postgres' ? isPostgresIdentifier(spec.target) : isMongoCollectionName(spec.target);
  if (!validTarget) throw invalid(`"${spec.target}" is not an allowed ${targetWord(spec.engine)} name.`);
  if (spec.columns.length === 0 || spec.columns.length > MAX_INDEX_COLUMNS) {
    throw invalid(`An index needs 1 to ${MAX_INDEX_COLUMNS} columns.`);
  }
  const seen = new Set<string>();
  for (const { name, order } of spec.columns) {
    if (!valid(name)) throw invalid(`"${name}" is not an allowed ${columnWord(spec.engine)} name.`);
    if (order !== 'asc' && order !== 'desc') throw invalid(`The order of ${name} must be asc or desc.`);
    if (seen.has(name)) throw invalid(`${name} appears twice.`);
    seen.add(name);
  }
}

const invalid = (message: string) => new AppError(400, 'INVALID_INDEX', message);
export const targetWord = (engine: DatabaseEngine) => (engine === 'postgres' ? 'table' : 'collection');
export const columnWord = (engine: DatabaseEngine) => (engine === 'postgres' ? 'column' : 'field');

/**
 * A name that says what the index is. Descending keys are marked, so that (a) and (a DESC)
 * get different names. PostgreSQL cuts names at 63 bytes, so a long one ends in a hash
 * instead, which keeps it unique.
 */
export function indexNameFor(spec: IndexSpec): string {
  if (spec.engine === 'mongodb') {
    return MANAGED_PREFIX + spec.columns.map(({ name, order }) => `${name}_${order === 'desc' ? -1 : 1}`).join('_');
  }
  const name = `${MANAGED_PREFIX}${spec.target}_${spec.columns.map(({ name, order }) => (order === 'desc' ? `${name}_desc` : name)).join('_')}_idx`;
  if (name.length <= 63) return name;
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 8);
  return `${name.slice(0, 54)}_${hash}`;
}

/** Always quoted, so a column called "order" or "user" is still right. */
export const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function postgresCreateCommand(spec: IndexSpec, name = indexNameFor(spec)): string {
  const keys = spec.columns.map(({ name: column, order }) => `${quoteIdentifier(column)}${order === 'desc' ? ' DESC' : ''}`);
  return `CREATE INDEX ${quoteIdentifier(name)} ON ${quoteIdentifier(DEMO_SCHEMA)}.${quoteIdentifier(spec.target)} USING btree (${keys.join(', ')})`;
}

export function postgresDropCommand(name: string): string {
  return `DROP INDEX ${quoteIdentifier(DEMO_SCHEMA)}.${quoteIdentifier(name)}`;
}

export function mongoKeyPattern(columns: readonly IndexColumnSpec[]): Record<string, 1 | -1> {
  return Object.fromEntries(columns.map(({ name, order }) => [name, order === 'desc' ? -1 : 1]));
}

/** What you would type in mongosh. QLens runs the same thing through the driver. */
export function mongoCreateCommand(spec: IndexSpec, name = indexNameFor(spec)): string {
  return `db.getCollection(${JSON.stringify(spec.target)}).createIndex(${JSON.stringify(mongoKeyPattern(spec.columns))}, { name: ${JSON.stringify(name)} })`;
}

export function mongoDropCommand(collection: string, name: string): string {
  return `db.getCollection(${JSON.stringify(collection)}).dropIndex(${JSON.stringify(name)})`;
}

export function createCommandFor(spec: IndexSpec): string {
  return spec.engine === 'postgres' ? postgresCreateCommand(spec) : mongoCreateCommand(spec);
}
