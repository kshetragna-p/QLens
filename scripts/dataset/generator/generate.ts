import { createHash } from 'node:crypto';
import { createRandom, randomInt, skewedIndex, weightedPicker, type Random } from './random.js';
import {
  ADJECTIVES,
  CATEGORY_GROUPS,
  FIRST_NAMES,
  ITEMS_PER_ORDER,
  LAST_NAMES,
  MONTHLY_ORDERS,
  PAYMENT_METHODS_ELSEWHERE,
  PAYMENT_METHODS_INDIA,
  PLACES,
  type PaymentMethod,
  type Place,
} from './reference-data.js';

export interface Category {
  id: number;
  parentId: number | null;
  name: string;
}

export interface Customer extends Place {
  id: number;
  fullName: string;
  email: string;
  signedUpAt: Date;
}

export interface Product {
  id: number;
  category: Category;
  parentCategory: string;
  sku: string;
  name: string;
  priceCents: number;
  active: boolean;
  createdAt: Date;
}

export type OrderStatus = 'pending' | 'shipped' | 'delivered' | 'cancelled' | 'returned';

export interface OrderItem {
  product: Product;
  quantity: number;
  unitPriceCents: number;
}

export interface Payment {
  id: number;
  method: PaymentMethod;
  status: 'pending' | 'captured' | 'failed' | 'refunded';
  amountCents: number;
  createdAt: Date;
  paidAt: Date | null;
}

export interface Order {
  id: number;
  customerId: number;
  status: OrderStatus;
  shipTo: Place;
  totalCents: number;
  orderedAt: Date;
  items: OrderItem[];
  payments: Payment[];
}

export interface DatasetSize {
  orders: number;
  customers: number;
  products: number;
}

/** Everything scales with the number of orders, so each size has the same proportions. */
export function sizeFor(orders: number): DatasetSize {
  return { orders, customers: orders / 5, products: orders / 20 };
}

export const SIZES = {
  small: sizeFor(10_000),
  medium: sizeFor(100_000),
  large: sizeFor(500_000),
};
export type SizeName = keyof typeof SIZES;

export const DEFAULT_SEED = 42;

const MINUTE = 60_000;
const DAY = 86_400_000;

// Fixed dates. Using "now" would give different data, and different plans, every day.
const SHOP_OPENED = Date.UTC(2023, 0, 1);
export const ORDERS_START = Date.UTC(2024, 0, 1);
export const ORDERS_END = Date.UTC(2026, 0, 1);

/** One random stream per kind of record. */
const STREAM = { customers: 1, products: 2, orders: 3 };

export interface Dataset {
  categories: Category[];
  customers: Customer[];
  products: Product[];
  /** Yields orders in batches, so that 500,000 of them never sit in memory at once. */
  orderBatches: (batchSize?: number) => Generator<Order[]>;
}

export function generateDataset(size: DatasetSize, seed = DEFAULT_SEED): Dataset {
  const categories = generateCategories();
  const customers = generateCustomers(size.customers, seed);
  const products = generateProducts(size.products, categories, seed);
  return {
    categories,
    customers,
    products,
    orderBatches: (batchSize = 5_000) =>
      generateOrders(size.orders, customers, products, seed, batchSize),
  };
}

function generateCategories(): Category[] {
  const parents = CATEGORY_GROUPS.map(({ name }, index) => ({ id: index + 1, parentId: null, name }));
  const children = CATEGORY_GROUPS.flatMap(({ children: names }, group) =>
    names.map((name, index) => ({ id: parents.length + group * 4 + index + 1, parentId: group + 1, name })),
  );
  return [...parents, ...children];
}

function generateCustomers(count: number, seed: number): Customer[] {
  const random = createRandom(seed, STREAM.customers);
  const pickPlace = weightedPicker(PLACES);

  return Array.from({ length: count }, (_, index) => {
    const id = index + 1;
    const first = pick(FIRST_NAMES, random);
    const last = pick(LAST_NAMES, random);
    return {
      id,
      fullName: `${first} ${last}`,
      email: `${first}.${last}.${id}@example.com`.toLowerCase(),
      ...pickPlace(random),
      // Sign-ups are in ID order, as they would be with a real sequence.
      signedUpAt: spread(SHOP_OPENED, ORDERS_END, index, count, random),
    };
  });
}

function generateProducts(count: number, categories: Category[], seed: number): Product[] {
  const random = createRandom(seed, STREAM.products);
  const pickGroup = weightedPicker(CATEGORY_GROUPS.map((group, index) => [index, group.weight] as const));
  const parentCount = CATEGORY_GROUPS.length;

  return Array.from({ length: count }, (_, index) => {
    const id = index + 1;
    const group = pickGroup(random);
    const category = categories[parentCount + group * 4 + skewedIndex(random, 4)] as Category;
    const { name: parentCategory, basePriceCents } = CATEGORY_GROUPS[group] as (typeof CATEGORY_GROUPS)[0];
    // Cubing gives many cheap products and a few that cost up to eight times the base.
    const value = random();
    const rawPrice = basePriceCents * (0.5 + 7.5 * value * value * value);
    return {
      id,
      category,
      parentCategory,
      sku: `${parentCategory.slice(0, 3).toUpperCase()}-${String(id).padStart(6, '0')}`,
      name: `${pick(ADJECTIVES, random)} ${category.name.toLowerCase()} ${id}`,
      priceCents: Math.floor(rawPrice / 100) * 100 + 99,
      active: random() < 0.93,
      createdAt: spread(SHOP_OPENED, ORDERS_START, index, count, random),
    };
  });
}

function* generateOrders(
  count: number,
  customers: Customer[],
  products: Product[],
  seed: number,
  batchSize: number,
): Generator<Order[]> {
  const random = createRandom(seed, STREAM.orders);
  const pickItemCount = weightedPicker(ITEMS_PER_ORDER);
  const pickIndiaMethod = weightedPicker(PAYMENT_METHODS_INDIA);
  const pickOtherMethod = weightedPicker(PAYMENT_METHODS_ELSEWHERE);

  let batch: Order[] = [];
  let paymentId = 0;
  let signedUp = 0;

  for (let index = 0; index < count; index += 1) {
    const orderedAt = orderTime((index + random()) / count);

    // Both lists are in time order, so one moving counter knows who has signed up by now.
    while (signedUp < customers.length && (customers[signedUp] as Customer).signedUpAt <= orderedAt) {
      signedUp += 1;
    }
    // Skewed: a few customers order very often and some never do.
    const customer = customers[skewedIndex(random, signedUp)] as Customer;

    const items = generateItems(pickItemCount(random), products, random);
    const totalCents = items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0);
    const status = pickStatus((ORDERS_END - orderedAt.getTime()) / DAY, random);
    // One order in twelve goes somewhere other than the customer's own city.
    const shipTo = random() < 1 / 12 ? (customers[randomInt(random, 0, signedUp - 1)] as Customer) : customer;
    const method = (customer.country === 'IN' ? pickIndiaMethod : pickOtherMethod)(random);

    const payments = generatePayments({ status, method, totalCents, orderedAt }, random).map((payment) => ({
      id: (paymentId += 1),
      ...payment,
    }));

    batch.push({
      id: index + 1,
      customerId: customer.id,
      status,
      shipTo: { city: shipTo.city, country: shipTo.country },
      totalCents,
      orderedAt,
      items,
      payments,
    });
    if (batch.length === batchSize) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length > 0) yield batch;
}

function generateItems(count: number, products: Product[], random: Random): OrderItem[] {
  // A Map keeps each product at most once per order, as the primary key requires. Picking
  // the same product twice therefore gives one item fewer.
  const items = new Map<number, OrderItem>();
  for (let index = 0; index < count; index += 1) {
    const product = products[skewedIndex(random, products.length)] as Product;
    const discounted = random() < 0.15;
    items.set(product.id, {
      product,
      quantity: random() < 0.8 ? 1 : randomInt(random, 2, 4),
      unitPriceCents: discounted ? Math.floor((product.priceCents * 9) / 10) : product.priceCents,
    });
  }
  return [...items.values()];
}

/** Recent orders are still on their way. Older ones have almost all been delivered. */
function pickStatus(ageInDays: number, random: Random): OrderStatus {
  const value = random();
  if (value < 0.05) return 'cancelled';
  if (ageInDays < 3) return value < 0.75 ? 'pending' : 'shipped';
  if (ageInDays < 10) return value < 0.6 ? 'shipped' : 'delivered';
  return value < 0.08 ? 'returned' : 'delivered';
}

interface PaymentContext {
  status: OrderStatus;
  method: PaymentMethod;
  totalCents: number;
  orderedAt: Date;
}

function generatePayments(order: PaymentContext, random: Random): Omit<Payment, 'id'>[] {
  const { status, method, totalCents: amountCents, orderedAt } = order;
  const later = (milliseconds: number) => new Date(orderedAt.getTime() + Math.floor(milliseconds));
  const payments: Omit<Payment, 'id'>[] = [];

  if (method === 'cash_on_delivery') {
    const collected = status === 'delivered' || status === 'returned';
    payments.push({
      method,
      status: collected ? (status === 'returned' ? 'refunded' : 'captured') : status === 'cancelled' ? 'failed' : 'pending',
      amountCents,
      createdAt: orderedAt,
      paidAt: collected ? later((1 + 2 * random()) * DAY) : null,
    });
    return payments;
  }

  // Some online payments fail first and succeed on the next attempt.
  if (random() < 0.06) {
    payments.push({ method, status: 'failed', amountCents, createdAt: orderedAt, paidAt: null });
  }
  const createdAt = payments.length > 0 ? later(5 * MINUTE) : orderedAt;
  const neverPaid = status === 'cancelled' && random() < 0.4;
  payments.push({
    method,
    status: neverPaid ? 'failed' : status === 'cancelled' || status === 'returned' ? 'refunded' : 'captured',
    amountCents,
    createdAt,
    paidAt: neverPaid ? null : new Date(createdAt.getTime() + randomInt(random, 5, 90) * 1000),
  });
  return payments;
}

const MONTH_STARTS = MONTHLY_ORDERS.map((_, month) => Date.UTC(2024, month, 1));
const TOTAL_WEIGHT = MONTHLY_ORDERS.reduce((sum, weight) => sum + weight, 0);

/**
 * Turns a position from 0 to 1 into a time, spending more positions on busy months. Rising
 * positions give rising times, so order IDs and dates rise together as in a real shop.
 */
function orderTime(position: number): Date {
  let remaining = position * TOTAL_WEIGHT;
  for (let month = 0; month < MONTHLY_ORDERS.length; month += 1) {
    const weight = MONTHLY_ORDERS[month] as number;
    if (remaining < weight) {
      const start = MONTH_STARTS[month] as number;
      const end = MONTH_STARTS[month + 1] ?? ORDERS_END;
      return new Date(start + Math.floor((remaining / weight) * (end - start)));
    }
    remaining -= weight;
  }
  return new Date(ORDERS_END - 1);
}

/** Spaces `count` records over a period in order, each at a random point in its own slot. */
function spread(from: number, to: number, index: number, count: number, random: Random): Date {
  return new Date(from + Math.floor(((index + random()) / count) * (to - from)));
}

function pick<T>(items: readonly T[], random: Random): T {
  return items[Math.floor(random() * items.length)] as T;
}

/** A hash of every generated value. Equal hashes mean identical datasets. */
export function hashDataset({ categories, customers, products, orderBatches }: Dataset): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([categories, customers, products]));
  for (const batch of orderBatches()) {
    for (const order of batch) {
      const items = order.items.map((item) => [item.product.id, item.quantity, item.unitPriceCents]);
      hash.update(JSON.stringify({ ...order, items }));
    }
  }
  return hash.digest('hex');
}
