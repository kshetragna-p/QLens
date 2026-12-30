import { QUERY_LIMITS } from '../config/query-rules.js';

/** Shortens very long values, so that one huge cell cannot freeze the browser. */
export function clip(value: string): string {
  if (value.length <= QUERY_LIMITS.maxValueLength) return value;
  const total = value.length.toLocaleString('en-US');
  return `${value.slice(0, QUERY_LIMITS.maxValueLength)}… [${total} characters in total]`;
}
