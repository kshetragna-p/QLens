import { describe, expect, it } from 'vitest';
import {
  generateDataset,
  hashDataset,
  ORDERS_END,
  ORDERS_START,
  SIZES,
  sizeFor,
} from '../../dataset/generator/generate.js';

const dataset = generateDataset(SIZES.small);
const orders = [...dataset.orderBatches()].flat();
const share = (count: number) => count / orders.length;

describe('reproducibility', () => {
  it('produces exactly the recorded small dataset, on every computer', () => {
    // If you change the generator on purpose, replace this value. Anyone comparing results
    // with an older dataset needs to know that it changed.
    expect(hashDataset(dataset)).toBe('d98f72ebe3e9e720896026d6f3f8ddf6309f1df11118d3a0ecd629cdf8b681f9');
  });

  it('does not depend on the batch size', () => {
    expect([...dataset.orderBatches(777)].flat()).toEqual(orders);
  });

  it('produces different data for a different seed', () => {
    expect(hashDataset(generateDataset(SIZES.small, 7))).not.toBe(hashDataset(dataset));
  });
});

describe('sizes', () => {
  it('has the requested number of orders, with everything else in proportion', () => {
    expect(Object.values(SIZES).map((size) => size.orders)).toEqual([10_000, 100_000, 500_000]);
    expect(SIZES.large).toEqual({ orders: 500_000, customers: 100_000, products: 25_000 });
    expect(orders).toHaveLength(10_000);
    expect(dataset.customers).toHaveLength(2_000);
    expect(dataset.products).toHaveLength(500);
  });
});

describe('consistency', () => {
  it('gives every order valid items, a matching total and a customer who had signed up', () => {
    for (const order of orders) {
      const customer = dataset.customers[order.customerId - 1];
      expect(customer?.id).toBe(order.customerId);
      expect(customer?.signedUpAt.getTime()).toBeLessThanOrEqual(order.orderedAt.getTime());

      const productIds = order.items.map((item) => item.product.id);
      expect(productIds.length).toBeGreaterThan(0);
      expect(new Set(productIds).size).toBe(productIds.length);
      expect(order.items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0)).toBe(order.totalCents);
    }
  });

  it('records a payment time exactly when money moved', () => {
    for (const payment of orders.flatMap((order) => order.payments)) {
      expect(payment.paidAt !== null).toBe(['captured', 'refunded'].includes(payment.status));
    }
  });

  it('has unique emails, SKUs and payment IDs', () => {
    const payments = orders.flatMap((order) => order.payments);
    expect(new Set(dataset.customers.map(({ email }) => email)).size).toBe(2_000);
    expect(new Set(dataset.products.map(({ sku }) => sku)).size).toBe(500);
    expect(new Set(payments.map(({ id }) => id)).size).toBe(payments.length);
  });

  it('puts order dates in the two-year period, in ID order', () => {
    const times = orders.map((order) => order.orderedAt.getTime());
    expect(times[0]).toBeGreaterThanOrEqual(ORDERS_START);
    expect(times.at(-1)).toBeLessThan(ORDERS_END);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

describe('distributions', () => {
  it('has one very common status and one very rare one', () => {
    const count = (status: string) => orders.filter((order) => order.status === status).length;
    expect(share(count('delivered'))).toBeGreaterThan(0.85);
    expect(share(count('pending'))).toBeLessThan(0.01);
  });

  it('has frequent customers, and customers who never order', () => {
    const perCustomer = new Map<number, number>();
    for (const { customerId } of orders) perCustomer.set(customerId, (perCustomer.get(customerId) ?? 0) + 1);
    const top = [...perCustomer.values()].sort((a, b) => b - a).slice(0, 20);
    expect(share(top.reduce((sum, count) => sum + count, 0))).toBeGreaterThan(0.1);
    expect(perCustomer.size).toBeLessThan(dataset.customers.length * 0.95);
  });

  it('is busier in November than in February, and in 2025 than in 2024', () => {
    const inMonth = (month: string) => orders.filter((o) => o.orderedAt.toISOString().startsWith(month)).length;
    expect(inMonth('2025-11')).toBeGreaterThan(inMonth('2025-02') * 2);
    expect(inMonth('2025')).toBeGreaterThan(inMonth('2024'));
  });

  it('uses UPI only for customers in India', () => {
    for (const order of orders) {
      const customer = dataset.customers[order.customerId - 1];
      if (order.payments.some(({ method }) => method === 'upi')) expect(customer?.country).toBe('IN');
    }
  });

  it('works for a size of your own', () => {
    expect([...generateDataset(sizeFor(100)).orderBatches()].flat()).toHaveLength(100);
  });
});
