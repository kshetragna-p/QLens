import type { Db, Document } from 'mongodb';
import { COLLECTIONS } from '../../../database/mongodb/collections.js';

/** Counts what a pipeline returns. */
async function count(db: Db, collection: string, pipeline: Document[]): Promise<number> {
  const [result] = await db.collection(collection).aggregate([...pipeline, { $count: 'n' }]).toArray();
  return Number(result?.n ?? 0);
}

const sumOfItems = {
  $sum: {
    $map: { input: '$items', as: 'item', in: { $multiply: ['$$item.quantity', '$$item.unitPriceCents'] } },
  },
};

/**
 * MongoDB has no foreign keys, so nothing in the database enforces these references. Here
 * the checks are the only proof, whereas in PostgreSQL they confirm a guarantee.
 */
export const INTEGRITY_CHECKS: { name: string; count(db: Db): Promise<number> }[] = [
  {
    name: 'every document has the declared structure',
    async count(db) {
      let violations = 0;
      for (const { name, schema } of COLLECTIONS) {
        violations += await count(db, name, [{ $match: { $nor: [{ $jsonSchema: schema }] } }]);
      }
      return violations;
    },
  },
  {
    name: 'every order refers to an existing customer who had signed up',
    count: (db) =>
      count(db, 'orders', [
        // One lookup per customer instead of one per order.
        { $group: { _id: '$customerId', firstOrder: { $min: '$orderedAt' } } },
        { $lookup: { from: 'customers', localField: '_id', foreignField: '_id', as: 'customer' } },
        { $set: { signedUpAt: { $first: '$customer.signedUpAt' } } },
        {
          $match: {
            $expr: { $or: [{ $eq: [{ $size: '$customer' }, 0] }, { $lt: ['$firstOrder', '$signedUpAt'] }] },
          },
        },
      ]),
  },
  {
    name: 'every item refers to an existing product',
    count: (db) =>
      count(db, 'orders', [
        { $unwind: '$items' },
        { $group: { _id: '$items.productId' } },
        { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'product' } },
        { $match: { product: { $size: 0 } } },
      ]),
  },
  {
    name: 'every order total equals the sum of its items',
    count: (db) => count(db, 'orders', [{ $match: { $expr: { $ne: ['$totalCents', sumOfItems] } } }]),
  },
  {
    name: 'every payment is for the full amount',
    count: (db) =>
      count(db, 'orders', [
        { $match: { $expr: { $ne: [{ $setUnion: ['$payments.amountCents'] }, ['$totalCents']] } } },
      ]),
  },
  {
    name: 'every delivered order was paid exactly once',
    count: (db) =>
      count(db, 'orders', [
        { $match: { status: 'delivered' } },
        {
          $match: {
            $expr: {
              $ne: [
                {
                  $size: {
                    $filter: { input: '$payments', as: 'p', cond: { $eq: ['$$p.status', 'captured'] } },
                  },
                },
                1,
              ],
            },
          },
        },
      ]),
  },
];
