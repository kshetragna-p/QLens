import { describe, expect, it } from 'vitest';
import { COLLECTIONS, type JsonSchema } from '../../../database/mongodb/collections.js';
import { generateDataset, SIZES } from '../../dataset/generator/generate.js';
import { toCustomerDocument, toOrderDocument, toProductDocument } from '../../dataset/mongodb/documents.js';

const dataset = generateDataset(SIZES.small);
const [customers, products, orders] = COLLECTIONS.map(({ schema }) => schema) as [JsonSchema, JsonSchema, JsonSchema];

/** The BSON type the driver would store for a JavaScript value. */
function bsonType(value: unknown): string {
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'number') return Number.isInteger(value) && Math.abs(value) < 2 ** 31 ? 'int' : 'double';
  return typeof value;
}

/** Checks the parts of $jsonSchema that this project uses. Returns what is wrong. */
function violations(schema: JsonSchema, value: unknown, path = ''): string[] {
  if (bsonType(value) !== schema.bsonType) return [`${path}: ${bsonType(value)}, not ${String(schema.bsonType)}`];
  const found: string[] = [];
  if (schema.enum && !schema.enum.includes(value as string)) found.push(`${path}: ${String(value)} not allowed`);
  if (schema.minimum !== undefined && (value as number) < schema.minimum) found.push(`${path}: too small`);
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0)) found.push(`${path}: too few items`);
    for (const item of value) found.push(...violations(schema.items as JsonSchema, item, `${path}[]`));
  }
  if (schema.properties) {
    const fields = value as Record<string, unknown>;
    for (const name of schema.required ?? []) if (!(name in fields)) found.push(`${path}.${name}: missing`);
    for (const [name, child] of Object.entries(fields)) {
      const childSchema = schema.properties[name];
      found.push(...(childSchema ? violations(childSchema, child, `${path}.${name}`) : [`${path}.${name}: unexpected`]));
    }
  }
  return found;
}

describe('MongoDB documents', () => {
  it('all match the structure that MongoDB will enforce', () => {
    const batches = [...dataset.orderBatches()].flat();
    expect(dataset.customers.flatMap((row) => violations(customers, toCustomerDocument(row)))).toEqual([]);
    expect(dataset.products.flatMap((row) => violations(products, toProductDocument(row)))).toEqual([]);
    expect(batches.flatMap((row) => violations(orders, toOrderDocument(row)))).toEqual([]);
  });

  it('would be rejected if a field were wrong, so the check above means something', () => {
    const [batch] = dataset.orderBatches(1);
    const order = toOrderDocument((batch as NonNullable<typeof batch>)[0] as NonNullable<typeof batch>[0]);
    expect(violations(orders, { ...order, status: 'lost' })).toHaveLength(1);
    expect(violations(orders, { ...order, items: [] })).toHaveLength(1);
    expect(violations(orders, { ...order, extra: 1 })).toHaveLength(1);
    expect(violations(orders, { ...order, totalCents: '12' })).toHaveLength(1);
  });
});
