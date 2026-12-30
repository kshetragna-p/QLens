import { ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { parseMongoCommand } from '../../src/validators/mongo-command.validator.js';

describe('parseMongoCommand', () => {
  it('accepts find with every supported option', () => {
    const command = {
      find: 'orders',
      filter: { totalCents: { $gt: 100 } },
      projection: { items: 0 },
      sort: { createdAt: -1, _id: 1 },
      skip: 5,
      limit: 10,
      hint: '_id_',
    };
    expect(parseMongoCommand(JSON.stringify(command))).toEqual(command);
  });

  it('keeps the order of sort keys, because it changes the result', () => {
    const command = parseMongoCommand('{"find":"o","sort":{"b":1,"a":1}}');
    expect(Object.keys(('sort' in command && command.sort) || {})).toEqual(['b', 'a']);
  });

  it('turns Extended JSON into real dates and object IDs', () => {
    const command = parseMongoCommand(
      '{"find":"o","filter":{"d":{"$date":"2024-01-01T00:00:00Z"},"i":{"$oid":"64b000000000000000000000"}}}',
    );
    expect(command).toMatchObject({
      filter: { d: new Date('2024-01-01'), i: new ObjectId('64b000000000000000000000') },
    });
  });

  it.each(['$out', '$merge'])('rejects the write stage %s', (stage) => {
    const text = JSON.stringify({ aggregate: 'o', pipeline: [{ $match: {} }, { [stage]: 'copy' }] });
    expect(() => parseMongoCommand(text)).toThrow(/read-only/);
  });

  it.each([
    ['other commands', '{"dropDatabase":1}'],
    ['writes', '{"insert":"orders","documents":[{}]}'],
    ['a misspelled option', '{"find":"orders","filtr":{}}'],
    ['a collection name that is not text', '{"find":{"$ne":1}}'],
    ['mongosh syntax', 'db.orders.find({})'],
    ['a value that is not an object', '42'],
  ])('rejects %s', (_name, text) => {
    expect(() => parseMongoCommand(text)).toThrow();
  });
});

const pipeline = (...stages: object[]) => JSON.stringify({ aggregate: 'orders', pipeline: stages });
const find = (filter: object, rest: object = {}) => JSON.stringify({ find: 'orders', filter, ...rest });

describe('countDocuments', () => {
  it('accepts a filter and refuses options that only find has', () => {
    expect(parseMongoCommand('{"countDocuments":"orders","filter":{"status":"pending"}}')).toEqual({
      countDocuments: 'orders',
      filter: { status: 'pending' },
    });
    expect(() => parseMongoCommand('{"countDocuments":"orders","sort":{"a":1}}')).toThrow();
  });
});

describe('unsafe operations, wherever they are hidden', () => {
  const evil = { $function: { body: 'function() { return 1 }', args: [], lang: 'js' } };

  it.each([
    ['$out at the end', pipeline({ $match: {} }, { $out: 'copy' }), 'pipeline[1]'],
    ['$merge inside $lookup', pipeline({ $lookup: { from: 'customers', as: 'c', pipeline: [{ $merge: 'x' }] } }), '$lookup.pipeline[0]'],
    ['$out inside $facet', pipeline({ $facet: { a: [{ $out: 'x' }] } }), '$facet.a[0]'],
    ['$out inside $unionWith', pipeline({ $unionWith: { coll: 'products', pipeline: [{ $out: 'x' }] } }), '$unionWith.pipeline[0]'],
    ['$out two levels down', pipeline({ $facet: { a: [{ $lookup: { from: 'products', as: 'p', pipeline: [{ $out: 'x' }] } }] } }), '$lookup.pipeline[0]'],
    ['$where in a filter', find({ $where: 'sleep(1000)' }), 'filter.$where'],
    ['$where inside $or', find({ $or: [{ status: 'x' }, { $where: '1' }] }), 'filter.$or[1].$where'],
    ['$where in countDocuments', '{"countDocuments":"orders","filter":{"$where":"1"}}', 'filter.$where'],
    ['$function in $expr', find({ $expr: evil }), 'filter.$expr.$function'],
    ['$function in a projection', find({}, { projection: { x: evil } }), 'projection.x.$function'],
    ['$function deep in $project', pipeline({ $project: { x: { $add: [1, { $cond: [true, evil, 0] }] } } }), '$function'],
    ['$accumulator in $group', pipeline({ $group: { _id: 1, x: { $accumulator: {} } } }), '$accumulator'],
    ['$where in $match inside $lookup', pipeline({ $lookup: { from: 'products', as: 'p', pipeline: [{ $match: { $where: '1' } }] } }), '$match.$where'],
    ['$where behind a fake BSON marker', '{"find":"orders","filter":{"a":{"_bsontype":"ObjectId","$where":"1"}}}', '$where'],
    ['$where behind __proto__', '{"find":"orders","filter":{"__proto__":{"x":1},"$where":"1"}}', '$where'],
  ])('%s', (_name, text, place) => {
    expect(() => parseMongoCommand(text)).toThrow(expect.objectContaining({
      statusCode: 422,
      code: 'UNSUPPORTED_OPERATION',
      message: expect.stringContaining(place) as string,
    }) as Error);
  });

  it.each([
    ['an unknown stage', pipeline({ $currentOp: {} }), /not a supported stage/],
    ['an unknown filter operator', find({ a: { $bigger: 1 } }), /filter\.a\.\$bigger is not a supported/],
    ['two stages in one object', pipeline({ $match: {}, $limit: 1 }), /exactly one stage/],
    ['a $lookup in another database', pipeline({ $lookup: { from: { db: 'admin', coll: 'x' }, as: 'x', pipeline: [] } }), /name of a collection/],
    ['a $lookup without a collection', pipeline({ $lookup: { as: 'x', pipeline: [] } }), /name of a collection/],
    ['a system collection', '{"find":"system.users"}', /not a collection you can query/],
    ['a system collection in $unionWith', pipeline({ $unionWith: 'system.profile' }), /not a collection you can query/],
  ])('%s', (_name, text, message) => {
    expect(() => parseMongoCommand(text)).toThrow(message);
  });

  it('refuses extreme nesting', () => {
    const deep = '{"a":'.repeat(80) + '1' + '}'.repeat(80);
    expect(() => parseMongoCommand(`{"find":"orders","filter":${deep}}`)).toThrow(/nested deeper/);
  });
});

describe('safe operations that look similar', () => {
  it.each([
    ['a value that is the text "$out"', find({ status: '$out' })],
    ['a field called where', find({ where: 1 })],
    ['regular expressions, dates and logic', '{"find":"orders","filter":{"$and":[{"a":{"$regex":"^x","$options":"i"}},{"d":{"$gte":{"$date":"2025-01-01T00:00:00Z"}}},{"t":{"$not":{"$in":[1]}}}]}}'],
    ['comparing two fields', find({ $expr: { $gt: ['$a', { $multiply: ['$b', 2] }] } })],
    ['nested read-only pipelines', pipeline({ $facet: { a: [{ $count: 'n' }], b: [{ $unionWith: 'products' }] } })],
  ])('%s', (_name, text) => {
    expect(() => parseMongoCommand(text)).not.toThrow();
  });
});
