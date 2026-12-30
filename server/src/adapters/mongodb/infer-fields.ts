import type { Document } from 'mongodb';
import type { MongoField } from '../../types/schema.js';

const MAX_DEPTH = 5;

/**
 * Works out which fields a set of documents has. MongoDB stores no schema, so this is an
 * inference: a field that is rare enough can be missing from the sample.
 *
 * Documents must be read with promoteValues: false, because the driver otherwise turns
 * both Int32 and Double into a plain JavaScript number.
 */
export function inferFields(documents: Document[]): MongoField[] {
  const found = new Map<string, { types: Set<string>; documents: number }>();

  for (const document of documents) {
    // Counting each path once per document keeps presence at or below 100% inside arrays.
    const seen = new Set<string>();
    visit(document, '', 0, (path, type) => {
      const field = found.get(path) ?? { types: new Set<string>(), documents: 0 };
      field.types.add(type);
      if (!seen.has(path)) field.documents += 1;
      seen.add(path);
      found.set(path, field);
    });
  }

  return [...found].map(([path, field]) => ({
    path,
    types: [...field.types].sort(),
    presence: field.documents / documents.length,
  }));
}

function visit(
  value: Document,
  prefix: string,
  depth: number,
  report: (path: string, type: string) => void,
): void {
  for (const [key, child] of Object.entries(value) as [string, unknown][]) {
    const path = prefix ? `${prefix}.${key}` : key;
    const type = bsonTypeOf(child);
    report(path, type);
    if (depth + 1 >= MAX_DEPTH) continue;

    if (type === 'object') visit(child as Document, path, depth + 1, report);
    if (type === 'array') {
      for (const element of child as unknown[]) {
        if (bsonTypeOf(element) === 'object') visit(element as Document, `${path}[]`, depth + 1, report);
      }
    }
  }
}

/** Uses the same names as MongoDB's own $type operator. */
export function bsonTypeOf(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Date) return 'date';
  if (value instanceof RegExp) return 'regex';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'object') {
    const bsonType = (value as { _bsontype?: string })._bsontype;
    return bsonType ? (BSON_TYPE_NAMES[bsonType] ?? bsonType.toLowerCase()) : 'object';
  }
  return typeof value;
}

const BSON_TYPE_NAMES: Record<string, string> = {
  Int32: 'int',
  Double: 'double',
  Long: 'long',
  Decimal128: 'decimal',
  ObjectId: 'objectId',
  Binary: 'binData',
  Timestamp: 'timestamp',
};
