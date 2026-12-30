/**
 * The three collections of the demo dataset. MongoDB does not require a schema, but it can
 * enforce one: $jsonSchema makes it reject a document with the wrong structure.
 *
 * As in PostgreSQL, only essential indexes exist: _id, plus the two unique ones here.
 */

export interface JsonSchema {
  bsonType: string | string[];
  required?: string[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean;
  items?: JsonSchema;
  minItems?: number;
  minimum?: number;
  enum?: string[];
}

export interface CollectionDefinition {
  name: string;
  uniqueField?: string;
  schema: JsonSchema;
}

const int: JsonSchema = { bsonType: 'int' };
const positiveInt: JsonSchema = { bsonType: 'int', minimum: 1 };
const text: JsonSchema = { bsonType: 'string' };
const date: JsonSchema = { bsonType: 'date' };

/** An object where every listed field is required and no other field is allowed. */
function object(properties: Record<string, JsonSchema>, optional: string[] = []): JsonSchema {
  const required = Object.keys(properties).filter((name) => !optional.includes(name));
  return { bsonType: 'object', required, properties, additionalProperties: false };
}

const place = object({ city: text, country: text });

export const COLLECTIONS: CollectionDefinition[] = [
  {
    name: 'customers',
    uniqueField: 'email',
    // Embedded: an address belongs to one customer and is always read with them.
    schema: object({ _id: int, fullName: text, email: text, address: place, signedUpAt: date }),
  },
  {
    name: 'products',
    uniqueField: 'sku',
    schema: object({
      _id: int,
      sku: text,
      name: text,
      // Embedded copy: there are 40 categories, they hardly ever change, and showing a
      // product always shows its category. PostgreSQL has a table for these.
      category: object({ id: int, name: text, parent: text }),
      priceCents: positiveInt,
      active: { bsonType: 'bool' },
      createdAt: date,
    }),
  },
  {
    name: 'orders',
    schema: object({
      _id: int,
      // Referenced: a customer has a life of its own and any number of orders. Embedding
      // orders in the customer would grow that document without limit.
      customerId: int,
      status: { bsonType: 'string', enum: ['pending', 'shipped', 'delivered', 'cancelled', 'returned'] },
      shipTo: place,
      totalCents: positiveInt,
      orderedAt: date,
      // Embedded: items are few, belong to one order, and are always read with it. Each
      // also refers to its product, and copies the name so that showing an order needs no
      // second query.
      items: {
        bsonType: 'array',
        minItems: 1,
        items: object({ productId: int, name: text, quantity: positiveInt, unitPriceCents: positiveInt }),
      },
      payments: {
        bsonType: 'array',
        minItems: 1,
        items: object(
          {
            method: {
              bsonType: 'string',
              enum: ['upi', 'credit_card', 'debit_card', 'net_banking', 'wallet', 'cash_on_delivery'],
            },
            status: { bsonType: 'string', enum: ['pending', 'captured', 'failed', 'refunded'] },
            amountCents: positiveInt,
            createdAt: date,
            // Absent, rather than null, when no money moved.
            paidAt: date,
          },
          ['paidAt'],
        ),
      },
    }),
  },
];
