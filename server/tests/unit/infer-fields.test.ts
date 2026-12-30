import { Decimal128, Double, Int32, Long, ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { bsonTypeOf, inferFields } from '../../src/adapters/mongodb/infer-fields.js';

describe('inferFields', () => {
  it('reports mixed types and how often a field is present', () => {
    const fields = inferFields([{ a: new Int32(1), b: 'x' }, { a: 'text' }]);
    expect(fields).toEqual([
      { path: 'a', types: ['int', 'string'], presence: 1 },
      { path: 'b', types: ['string'], presence: 0.5 },
    ]);
  });

  it('describes nested objects and arrays without counting a document twice', () => {
    const fields = inferFields([{ items: [{ id: new Int32(1) }, { id: new Int32(2) }], at: { city: 'x' } }]);
    expect(fields).toEqual([
      { path: 'items', types: ['array'], presence: 1 },
      { path: 'items[].id', types: ['int'], presence: 1 },
      { path: 'at', types: ['object'], presence: 1 },
      { path: 'at.city', types: ['string'], presence: 1 },
    ]);
  });

  it('returns nothing for an empty collection', () => {
    expect(inferFields([])).toEqual([]);
  });

  it.each([
    [new Int32(1), 'int'],
    [new Double(1), 'double'],
    [Long.fromNumber(1), 'long'],
    [Decimal128.fromString('1'), 'decimal'],
    [new ObjectId(), 'objectId'],
    [new Date(), 'date'],
    [true, 'bool'],
    [null, 'null'],
  ])('names BSON type %#', (value, type) => {
    expect(bsonTypeOf(value)).toBe(type);
  });
});
