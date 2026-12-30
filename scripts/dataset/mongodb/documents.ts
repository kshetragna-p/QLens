import type { Customer, Order, Product } from '../generator/generate.js';

/** The same facts as the PostgreSQL rows, arranged the way a document database reads them. */

export function toCustomerDocument({ id, fullName, email, city, country, signedUpAt }: Customer) {
  return { _id: id, fullName, email, address: { city, country }, signedUpAt };
}

export function toProductDocument(product: Product) {
  const { id, sku, name, category, parentCategory, priceCents, active, createdAt } = product;
  return {
    _id: id,
    sku,
    name,
    category: { id: category.id, name: category.name, parent: parentCategory },
    priceCents,
    active,
    createdAt,
  };
}

export function toOrderDocument(order: Order) {
  const { id, customerId, status, shipTo, totalCents, orderedAt, items, payments } = order;
  return {
    _id: id,
    customerId,
    status,
    shipTo,
    totalCents,
    orderedAt,
    items: items.map(({ product, quantity, unitPriceCents }) => ({
      productId: product.id,
      name: product.name,
      quantity,
      unitPriceCents,
    })),
    // A payment needs no ID of its own here: it is found through its order.
    payments: payments.map(({ method, status: paymentStatus, amountCents, createdAt, paidAt }) => ({
      method,
      status: paymentStatus,
      amountCents,
      createdAt,
      ...(paidAt && { paidAt }),
    })),
  };
}
