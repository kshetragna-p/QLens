/**
 * Converts PostgreSQL's error position to an index into a JavaScript string. PostgreSQL
 * counts characters from 1. JavaScript counts UTF-16 units, so an emoji takes two.
 */
export function toStringIndex(text: string, position: number): number {
  return Array.from(text).slice(0, position - 1).join('').length;
}
