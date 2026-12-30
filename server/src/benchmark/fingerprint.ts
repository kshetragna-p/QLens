import { createHash } from 'node:crypto';
import type { ResultFingerprint } from '../types/benchmark.js';

/** JSON with object keys sorted, so that {a, b} and {b, a} give the same text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * Two hashes of a result: of the rows as returned, and of the rows sorted. Comparing the
 * second tells whether two queries return the same rows, whatever their order. Each row is
 * hashed as canonical JSON, so equal values always give equal text.
 */
export function fingerprint(rows: readonly unknown[], columns: string[] | null, truncated: boolean): ResultFingerprint {
  const lines = rows.map(canonicalJson);
  return {
    rowCount: rows.length,
    columns,
    orderedHash: sha256(lines.join('\n')),
    unorderedHash: sha256([...lines].sort().join('\n')),
    truncated,
  };
}
