import type pg from 'pg';
import type { Dataset, Order } from '../generator/generate.js';
import { bulkInsert } from './bulk-insert.js';

const iso = (date: Date) => date.toISOString();

export async function loadRows(client: pg.Client, dataset: Dataset): Promise<void> {
  const { categories, customers, products } = dataset;

  await bulkInsert(client, 'shop.categories', [
    ['id', 'integer', categories.map((row) => row.id)],
    ['parent_id', 'integer', categories.map((row) => row.parentId)],
    ['name', 'text', categories.map((row) => row.name)],
  ]);
  await bulkInsert(client, 'shop.customers', [
    ['id', 'integer', customers.map((row) => row.id)],
    ['full_name', 'text', customers.map((row) => row.fullName)],
    ['email', 'text', customers.map((row) => row.email)],
    ['city', 'text', customers.map((row) => row.city)],
    ['country_code', 'text', customers.map((row) => row.country)],
    ['signed_up_at', 'timestamptz', customers.map((row) => iso(row.signedUpAt))],
  ]);
  await bulkInsert(client, 'shop.products', [
    ['id', 'integer', products.map((row) => row.id)],
    ['category_id', 'integer', products.map((row) => row.category.id)],
    ['sku', 'text', products.map((row) => row.sku)],
    ['name', 'text', products.map((row) => row.name)],
    ['price_cents', 'integer', products.map((row) => row.priceCents)],
    ['is_active', 'boolean', products.map((row) => row.active)],
    ['created_at', 'timestamptz', products.map((row) => iso(row.createdAt))],
  ]);

  for (const batch of dataset.orderBatches()) await loadOrders(client, batch);
}

async function loadOrders(client: pg.Client, orders: Order[]): Promise<void> {
  await bulkInsert(client, 'shop.orders', [
    ['id', 'integer', orders.map((row) => row.id)],
    ['customer_id', 'integer', orders.map((row) => row.customerId)],
    ['status', 'text', orders.map((row) => row.status)],
    ['shipping_city', 'text', orders.map((row) => row.shipTo.city)],
    ['shipping_country', 'text', orders.map((row) => row.shipTo.country)],
    ['total_cents', 'integer', orders.map((row) => row.totalCents)],
    ['ordered_at', 'timestamptz', orders.map((row) => iso(row.orderedAt))],
  ]);

  const items = orders.flatMap((order) => order.items.map((item) => ({ orderId: order.id, ...item })));
  await bulkInsert(client, 'shop.order_items', [
    ['order_id', 'integer', items.map((row) => row.orderId)],
    ['product_id', 'integer', items.map((row) => row.product.id)],
    ['quantity', 'integer', items.map((row) => row.quantity)],
    ['unit_price_cents', 'integer', items.map((row) => row.unitPriceCents)],
  ]);

  const payments = orders.flatMap((order) => order.payments.map((payment) => ({ orderId: order.id, ...payment })));
  await bulkInsert(client, 'shop.payments', [
    ['id', 'integer', payments.map((row) => row.id)],
    ['order_id', 'integer', payments.map((row) => row.orderId)],
    ['method', 'text', payments.map((row) => row.method)],
    ['status', 'text', payments.map((row) => row.status)],
    ['amount_cents', 'integer', payments.map((row) => row.amountCents)],
    ['created_at', 'timestamptz', payments.map((row) => iso(row.createdAt))],
    ['paid_at', 'timestamptz', payments.map((row) => row.paidAt && iso(row.paidAt))],
  ]);
}
