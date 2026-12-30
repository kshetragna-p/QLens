import { describe, expect, it } from 'vitest';
import { COLLECTIONS } from '../../../database/mongodb/collections.js';
import {
  checkSpecShape,
  indexNameFor,
  isMongoFieldPath,
  isPostgresIdentifier,
  mongoCreateCommand,
  mongoDropCommand,
  postgresCreateCommand,
  postgresDropCommand,
} from '../../src/advisor/index-spec.js';
import { DEMO_COLLECTIONS } from '../../src/config/demo-dataset.js';
import type { IndexSpec } from '../../src/types/advisor.js';

const pg = (target: string, ...columns: string[]): IndexSpec => ({
  engine: 'postgres',
  target,
  columns: columns.map((column) => ({ name: column.replace(' desc', ''), order: column.endsWith(' desc') ? 'desc' : 'asc' })),
});

describe('identifiers', () => {
  it.each(['orders', 'customer_id', '_x', 'a1'])('accepts the PostgreSQL name %s', (name) => expect(isPostgresIdentifier(name)).toBe(true));

  it.each([
    'Orders', '1orders', 'orders;', 'orders"', 'a b', '', 'shop.orders', "x'--", 'a'.repeat(64), 'ordérs', 'id) WITH (fillfactor=10',
  ])('refuses the PostgreSQL name %j', (name) => expect(isPostgresIdentifier(name)).toBe(false));

  it.each(['customerId', 'items.productId', 'shipTo.city'])('accepts the MongoDB field %s', (path) => expect(isMongoFieldPath(path)).toBe(true));

  it.each(['$where', 'items.$', 'a..b', '.a', 'a.', 'items[].productId', 'a b', 'a.b.c.d.e.f', ''])('refuses the MongoDB field %j', (path) =>
    expect(isMongoFieldPath(path)).toBe(false),
  );
});

describe('checking a spec', () => {
  it('passes a valid one', () => expect(() => checkSpecShape(pg('orders', 'customer_id', 'ordered_at desc'))).not.toThrow());

  it.each<[IndexSpec, RegExp]>([
    [pg('orders'), /1 to 4 columns/],
    [pg('orders', 'a', 'b', 'c', 'd', 'e'), /1 to 4 columns/],
    [pg('orders', 'a', 'a'), /twice/],
    [pg('orders; drop', 'a'), /not an allowed table/],
    [pg('orders', 'a"; drop'), /not an allowed column/],
    [{ engine: 'postgres', target: 'orders', columns: [{ name: 'a', order: 'sideways' as 'asc' }] }, /asc or desc/],
    [{ engine: 'mongodb', target: 'system.users', columns: [{ name: 'a', order: 'asc' }] }, /not an allowed collection/],
  ])('refuses %j', (spec, message) => expect(() => checkSpecShape(spec)).toThrow(message));
});

describe('names and commands', () => {
  it('names an index by its table and keys, marking descending keys', () => {
    expect(indexNameFor(pg('orders', 'customer_id'))).toBe('qlens_orders_customer_id_idx');
    expect(indexNameFor(pg('orders', 'customer_id', 'ordered_at desc'))).toBe('qlens_orders_customer_id_ordered_at_desc_idx');
  });

  it('keeps long names within 63 bytes, and unique', () => {
    const one = indexNameFor(pg('order_items', 'unit_price_cents', 'quantity', 'product_id', 'order_id'));
    const other = indexNameFor(pg('order_items', 'unit_price_cents', 'quantity', 'product_id', 'order_id desc'));
    expect(one.length).toBeLessThanOrEqual(63);
    expect(one).toMatch(/^qlens_order_items_.*_[0-9a-f]{8}$/);
    expect(one).not.toBe(other);
  });

  it('quotes every identifier in the SQL it generates', () => {
    expect(postgresCreateCommand(pg('orders', 'customer_id', 'ordered_at desc'))).toBe(
      'CREATE INDEX "qlens_orders_customer_id_ordered_at_desc_idx" ON "shop"."orders" USING btree ("customer_id", "ordered_at" DESC)',
    );
    expect(postgresDropCommand('qlens_orders_customer_id_idx')).toBe('DROP INDEX "shop"."qlens_orders_customer_id_idx"');
  });

  it('writes MongoDB commands as mongosh would take them', () => {
    const spec: IndexSpec = { engine: 'mongodb', target: 'orders', columns: [{ name: 'customerId', order: 'asc' }, { name: 'orderedAt', order: 'desc' }] };
    expect(indexNameFor(spec)).toBe('qlens_customerId_1_orderedAt_-1');
    expect(mongoCreateCommand(spec)).toBe('db.getCollection("orders").createIndex({"customerId":1,"orderedAt":-1}, { name: "qlens_customerId_1_orderedAt_-1" })');
    expect(mongoDropCommand('orders', 'qlens_customerId_1')).toBe('db.getCollection("orders").dropIndex("qlens_customerId_1")');
  });
});

describe('the demo dataset', () => {
  it('lists the same collections as the dataset definition', () => {
    expect([...DEMO_COLLECTIONS].sort()).toEqual(COLLECTIONS.map(({ name }) => name).sort());
  });
});
