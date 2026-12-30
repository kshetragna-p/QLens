import { describe, expect, it } from 'vitest';
import { adviseMongo } from '../../src/advisor/mongodb-advisor.js';
import { analyzeMongoCommand } from '../../src/advisor/mongodb-query-analysis.js';
import { parseMongoPlan } from '../../src/plans/mongodb-plan-parser.js';
import type { ExecutionPlan } from '../../src/types/plan.js';
import type { MongoCollection, MongoIndex } from '../../src/types/schema.js';
import { parseMongoCommand } from '../../src/validators/mongo-command.validator.js';
import { loadPlanFixture } from '../helpers/plan-fixtures.js';

// The plan fixtures are constructed from MongoDB's documented explain format. Each holds the
// command it explains. The integration tests run the same rules on real MongoDB output.

const index = (name: string, keys: Record<string, 1 | -1>, extra: Partial<MongoIndex> = {}): MongoIndex => ({ name, keys, unique: false, partial: false, sparse: false, ...extra });

function orders(indexes: MongoIndex[] = [], documents = 10_000): MongoCollection {
  return {
    name: 'orders',
    documentCount: { estimated: documents, exact: null },
    totalBytes: 0,
    sampledDocuments: 100,
    fields: ['_id', 'customerId', 'status', 'totalCents', 'orderedAt', 'shipTo.city', 'items[].productId'].map((path) => ({ path, types: ['int'], presence: 1 })),
    indexes: [index('_id_', { _id: 1 }, { unique: true }), ...indexes],
  };
}

type MongoPlan = Extract<ExecutionPlan, { engine: 'mongodb' }>;

function fromFixture(name: string, collection: MongoCollection = orders()) {
  const fixture = loadPlanFixture('mongodb', name);
  const { $db: _db, maxTimeMS: _time, cursor: _cursor, ...command } = (fixture.plan as { command: Record<string, unknown> }).command;
  const shape = analyzeMongoCommand(parseMongoCommand(JSON.stringify(command)));
  return adviseMongo(shape, parseMongoPlan(fixture.plan, fixture.mode), collection);
}

/** A minimal real-shaped plan: a COLLSCAN, optionally under a SORT. */
function collscanPlan({ examined, kept, sort = false }: { examined: number; kept: number; sort?: boolean }): MongoPlan {
  const scan = { stage: 'COLLSCAN', nReturned: kept, docsExamined: examined, executionTimeMillisEstimate: 3 };
  const stages = sort ? { stage: 'SORT', nReturned: Math.min(kept, 10), executionTimeMillisEstimate: 4, inputStage: scan } : scan;
  const winning = sort ? { stage: 'SORT', inputStage: { stage: 'COLLSCAN' } } : { stage: 'COLLSCAN' };
  return parseMongoPlan(
    {
      explainVersion: '1',
      queryPlanner: { namespace: 'qlens.orders', winningPlan: winning, rejectedPlans: [] },
      executionStats: { nReturned: stages.nReturned, executionTimeMillis: 5, totalDocsExamined: examined, totalKeysExamined: 0, executionStages: stages },
    },
    'actual',
  );
}

const columns = (result: ReturnType<typeof adviseMongo>) =>
  result.recommendations.map(({ ruleId, columns: keys }) => `${ruleId} ${keys.map(({ name, role, order }) => `${name}:${role}${order === 'desc' ? ':desc' : ''}`).join(', ')}`);

describe('reading a MongoDB command', () => {
  it('sorts conditions into equality, $in and range', () => {
    const shape = analyzeMongoCommand(parseMongoCommand(JSON.stringify({
      find: 'orders',
      filter: { customerId: 4, status: { $in: ['pending', 'shipped'] }, totalCents: { $gte: 100, $lt: 500 }, orderedAt: { $date: '2025-01-01T00:00:00Z' }, 'shipTo.city': { $eq: 'Pune' } },
      sort: { orderedAt: -1 },
      limit: 5,
    })));
    expect(shape.predicates).toEqual([
      { field: 'customerId', kind: 'equality' },
      { field: 'status', kind: 'in' },
      { field: 'totalCents', kind: 'range' },
      { field: 'orderedAt', kind: 'equality' },
      { field: 'shipTo.city', kind: 'equality' },
    ]);
    expect(shape.sort).toEqual([{ field: 'orderedAt', descending: true }]);
    expect(shape.limit).toBe(5);
  });

  it('reads $and, and ignores $or, $ne, $regex and $exists with a reason', () => {
    const shape = analyzeMongoCommand(parseMongoCommand(JSON.stringify({
      find: 'orders',
      filter: { $and: [{ customerId: 1 }, { status: { $ne: 'cancelled' } }], $or: [{ a: 1 }, { b: 2 }], 'shipTo.city': { $regex: '^P' }, totalCents: { $exists: true } },
    })));
    expect(shape.predicates).toEqual([{ field: 'customerId', kind: 'equality' }]);
    expect(shape.ignored.map(({ reason }) => reason.split(' ').slice(0, 2).join(' '))).toEqual(['$ne on', 'Conditions inside', 'The regular', '$exists on']);
  });

  it('uses only the start of a pipeline, up to the first stage that reshapes documents', () => {
    const shape = analyzeMongoCommand(parseMongoCommand(JSON.stringify({
      aggregate: 'orders',
      pipeline: [{ $match: { status: 'pending' } }, { $sort: { orderedAt: 1 } }, { $limit: 3 }, { $group: { _id: '$customerId' } }, { $match: { _id: 5 } }],
    })));
    expect(shape).toMatchObject({ predicates: [{ field: 'status', kind: 'equality' }], sort: [{ field: 'orderedAt', descending: false }], limit: 3 });
  });
});

describe('MongoDB rules on documented plan shapes', () => {
  it('MONGO_SELECTIVE_COLLSCAN: a collection scan that keeps 30 of 10,000', () => {
    expect(columns(fromFixture('classic-collscan'))).toEqual(['MONGO_SELECTIVE_COLLSCAN customerId:equality']);
  });

  it('MONGO_BLOCKING_SORT: an index serves the filter, but not the sort', () => {
    const result = fromFixture('classic-blocking-sort', orders([index('customerId_1', { customerId: 1 })]));
    expect(columns(result)).toEqual(['MONGO_BLOCKING_SORT customerId:equality, orderedAt:sort']);
    expect(result.recommendations[0]?.supersedes).toEqual(['customerId_1']);
    expect(result.recommendations[0]?.command).toBe('db.getCollection("orders").createIndex({"customerId":1,"orderedAt":1}, { name: "qlens_customerId_1_orderedAt_1" })');
  });

  it('MONGO_UNINDEXED_FILTER: from a plan without measurements, and says so', () => {
    const [recommendation] = fromFixture('classic-estimated').recommendations;
    expect(recommendation).toMatchObject({ ruleId: 'MONGO_UNINDEXED_FILTER', basis: 'estimated', columns: [{ name: 'status' }] });
    expect(recommendation?.limitations.join(' ')).toContain('cannot tell whether the filter is selective');
  });

  it('MONGO_EXAMINED_RATIO: an index is used, but 1,630 documents are examined for 3', () => {
    const result = fromFixture('classic-or-ratio', orders([index('customerId_1', { customerId: 1 }), index('totalCents_1', { totalCents: 1 })]));
    expect(columns(result)).toEqual(['MONGO_EXAMINED_RATIO status:equality']);
    expect(result.recommendations[0]?.limitations.join(' ')).toContain('Not considered: Conditions inside $or');
  });

  it('does not recommend an index for a filter that keeps 90%', () => {
    const result = fromFixture('sbe-group-then-sort');
    expect(result.recommendations).toEqual([]);
    expect(result.notes.map(({ ruleId }) => ruleId)).toEqual(['MONGO_UNSELECTIVE_COLLSCAN']);
  });
});

describe('Equality, Sort, Range', () => {
  const advise = (filter: object, sort: object | undefined, plan: MongoPlan, collection = orders()) =>
    adviseMongo(analyzeMongoCommand(parseMongoCommand(JSON.stringify({ find: 'orders', filter, ...(sort && { sort, limit: 10 }) }))), plan, collection);

  it('orders keys as equality, then sort, then range', () => {
    const result = advise({ totalCents: { $gt: 100 }, status: 'pending' }, { orderedAt: -1 }, collscanPlan({ examined: 10_000, kept: 40, sort: true }));
    expect(columns(result)).toEqual(['MONGO_SELECTIVE_COLLSCAN status:equality, orderedAt:sort, totalCents:range']);
    expect(result.recommendations[0]?.relatedRules).toEqual(['MONGO_ESR_ORDER', 'MONGO_BLOCKING_SORT']);
  });

  it('treats $in as a range when a sort follows it', () => {
    const plan = collscanPlan({ examined: 10_000, kept: 40, sort: true });
    expect(columns(advise({ status: { $in: ['a', 'b'] } }, { orderedAt: 1 }, plan))).toEqual(['MONGO_SELECTIVE_COLLSCAN orderedAt:sort, status:range']);
    expect(columns(advise({ status: { $in: ['a', 'b'] } }, undefined, collscanPlan({ examined: 10_000, kept: 40 })))).toEqual(['MONGO_SELECTIVE_COLLSCAN status:equality']);
  });

  it('keeps mixed sort directions, and drops them when all are descending', () => {
    const plan = collscanPlan({ examined: 10_000, kept: 40, sort: true });
    expect(columns(advise({ status: 'x' }, { orderedAt: -1, totalCents: 1 }, plan))).toEqual(['MONGO_SELECTIVE_COLLSCAN status:equality, orderedAt:sort:desc, totalCents:sort']);
    expect(columns(advise({ status: 'x' }, { orderedAt: -1, totalCents: -1 }, plan))).toEqual(['MONGO_SELECTIVE_COLLSCAN status:equality, orderedAt:sort, totalCents:sort']);
  });

  it('notes a multikey index for a field inside an array', () => {
    const [recommendation] = advise({ 'items.productId': 7 }, undefined, collscanPlan({ examined: 10_000, kept: 12 })).recommendations;
    expect(recommendation?.limitations.join(' ')).toContain('multikey');
  });

  it('does not repeat an index that exists, even in the reverse direction', () => {
    const plan = collscanPlan({ examined: 10_000, kept: 40, sort: true });
    const existing = orders([index('status_-1_orderedAt_-1', { status: -1, orderedAt: -1 })]);
    const result = advise({ status: 'x' }, { orderedAt: 1 }, plan, existing);
    expect(result.recommendations).toEqual([]);
    expect(result.notes[0]?.ruleId).toBe('MONGO_ALREADY_INDEXED');
  });

  it('ignores partial, sparse and text indexes when looking for one that covers', () => {
    const plan = collscanPlan({ examined: 10_000, kept: 40 });
    for (const existing of [
      index('partial', { status: 1 }, { partial: true }),
      index('sparse', { status: 1 }, { sparse: true }),
      { ...index('text', {}), keys: { status: 'text' } },
    ]) {
      expect(advise({ status: 'x' }, undefined, plan, orders([existing])).recommendations).toHaveLength(1);
    }
  });

  it('skips small collections, unselective scans, and sorts of everything', () => {
    expect(advise({ status: 'x' }, undefined, collscanPlan({ examined: 500, kept: 1 }), orders([], 500)).notes[0]?.ruleId).toBe('MONGO_SMALL_COLLECTION');
    expect(advise({ status: 'x' }, undefined, collscanPlan({ examined: 10_000, kept: 2_000 })).notes[0]?.ruleId).toBe('MONGO_UNSELECTIVE_COLLSCAN');
    const sortAll = adviseMongo(analyzeMongoCommand(parseMongoCommand('{"find":"orders","filter":{},"sort":{"totalCents":1}}')), collscanPlan({ examined: 10_000, kept: 10_000, sort: true }), orders());
    expect(sortAll.notes[0]?.ruleId).toBe('MONGO_SORT_ALL');
  });
});
