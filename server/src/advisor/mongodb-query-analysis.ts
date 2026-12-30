import type { Document } from 'mongodb';
import type { MongoCommand } from '../types/mongo-command.js';

/**
 * What the advisor needs from a MongoDB command: the fields it filters on, how, and the sort.
 * The command is already parsed and validated, so this reads its structure, never its text.
 */
export interface MongoQueryShape {
  collection: string;
  predicates: FieldPredicate[];
  sort: { field: string; descending: boolean }[];
  limit: number | null;
  ignored: { reason: string }[];
}

export interface FieldPredicate {
  field: string;
  kind: 'equality' | 'in' | 'range';
}

const RANGE = new Set(['$gt', '$gte', '$lt', '$lte']);

const isPlainObject = (value: unknown): value is Document =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

export function analyzeMongoCommand(command: MongoCommand): MongoQueryShape {
  if ('find' in command) {
    const shape = emptyShape(command.find);
    readFilter(command.filter, shape);
    if (command.sort) readSort(command.sort, shape);
    shape.limit = command.limit ?? null;
    return shape;
  }
  if ('countDocuments' in command) {
    const shape = emptyShape(command.countDocuments);
    readFilter(command.filter, shape);
    return shape;
  }

  // Only the start of a pipeline can use an index: $match, then $sort, then $limit, before
  // any stage that changes the documents. MongoDB moves these into the query layer itself.
  const shape = emptyShape(command.aggregate);
  for (const stage of command.pipeline) {
    const [name, value] = Object.entries(stage)[0] ?? [];
    if (name === '$match' && shape.sort.length === 0 && isPlainObject(value)) readFilter(value, shape);
    else if (name === '$sort' && shape.sort.length === 0 && isPlainObject(value)) readSort(value, shape);
    else if (name === '$limit' && typeof value === 'number' && shape.limit === null) shape.limit = value;
    else break;
  }
  return shape;
}

const emptyShape = (collection: string): MongoQueryShape => ({ collection, predicates: [], sort: [], limit: null, ignored: [] });

function readFilter(filter: Document, shape: MongoQueryShape): void {
  for (const [field, value] of Object.entries(filter)) {
    if (field === '$and' && Array.isArray(value)) {
      for (const part of value) if (isPlainObject(part)) readFilter(part, shape);
    } else if (field === '$or' || field === '$nor') {
      shape.ignored.push({ reason: `Conditions inside ${field} are not used. MongoDB can use a separate index for each branch of $or, which the advisor does not suggest.` });
    } else if (field.startsWith('$')) {
      shape.ignored.push({ reason: `${field} at the top of the filter is not used.` });
    } else {
      readCondition(field, value, shape);
    }
  }
}

/** Extended JSON turns { "$regex": ... } into a regular expression value, which is not an equality. */
const isRegularExpression = (value: unknown) =>
  value instanceof RegExp || (typeof value === 'object' && value !== null && (value as { _bsontype?: unknown })._bsontype === 'BSONRegExp');

function readCondition(field: string, value: unknown, shape: MongoQueryShape): void {
  if (isRegularExpression(value)) {
    shape.ignored.push({ reason: `The regular expression on ${field} is not used: an index helps only an anchored, case-sensitive prefix, which the advisor does not check.` });
    return;
  }
  const operators = isPlainObject(value) ? Object.keys(value) : [];
  // A plain value, or a subdocument without operators, is an exact match.
  if (operators.length === 0 || !operators.every((key) => key.startsWith('$'))) {
    add(shape, { field, kind: 'equality' });
    return;
  }
  for (const operator of operators) {
    if (operator === '$eq') add(shape, { field, kind: 'equality' });
    else if (operator === '$in') add(shape, { field, kind: 'in' });
    else if (RANGE.has(operator)) add(shape, { field, kind: 'range' });
    else shape.ignored.push({ reason: `${operator} on ${field} is not used: it cannot narrow an index search the way equality or a range can.` });
  }
}

function add(shape: MongoQueryShape, predicate: FieldPredicate): void {
  const existing = shape.predicates.find(({ field }) => field === predicate.field);
  // A field with both an equality and a range is used as an equality.
  if (!existing) shape.predicates.push(predicate);
  else if (predicate.kind === 'equality') existing.kind = 'equality';
}

function readSort(sort: Document, shape: MongoQueryShape): void {
  for (const [field, direction] of Object.entries(sort)) {
    if (direction !== 1 && direction !== -1) {
      shape.ignored.push({ reason: `Sorting on ${field} by ${JSON.stringify(direction)} is not used.` });
      shape.sort = [];
      return;
    }
    shape.sort.push({ field, descending: direction === -1 });
  }
}
