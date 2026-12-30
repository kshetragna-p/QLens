/** Reading values out of explain output, which differs between versions and never promises a field. */

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A number, or null. Also reads Extended JSON numbers such as { "$numberLong": "12" }. */
export function numberOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (isObject(value)) {
    const wrapped = value.$numberLong ?? value.$numberInt ?? value.$numberDouble ?? value.$numberDecimal;
    if (typeof wrapped === 'string' && wrapped.trim() !== '' && Number.isFinite(Number(wrapped))) {
      return Number(wrapped);
    }
  }
  return null;
}

export function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Shows any value in one line, shortened if it is long. */
export function describe(value: unknown, maxLength = 300): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

export function formatCount(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

/** "12x" or "1,393x", for a ratio of two counts where either can be 0. */
export function ratioBetween(a: number, b: number): number {
  return Math.max(a, b) / Math.max(Math.min(a, b), 1);
}
