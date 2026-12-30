import { BSON } from 'mongodb';
import { z } from 'zod';
import type { MongoCommand } from '../types/mongo-command.js';
import { AppError } from '../utils/app-error.js';
import { checkMongoCommand } from './mongo-operators.validator.js';

const jsonObject = z.record(z.string(), z.unknown());
const count = z.number().int().min(0);
const collection = z.string().min(1);
const hint = z.union([z.string().min(1), jsonObject]);

// strictObject refuses unknown options, so a misspelled "filtr" is an error instead of a
// query that silently matches everything.
const findCommand = z.strictObject({
  find: collection,
  filter: jsonObject.default({}),
  projection: jsonObject.optional(),
  sort: jsonObject.optional(),
  skip: count.optional(),
  limit: count.optional(),
  hint: hint.optional(),
});

const countCommand = z.strictObject({
  countDocuments: collection,
  filter: jsonObject.default({}),
  skip: count.optional(),
  limit: z.number().int().min(1).optional(),
  hint: hint.optional(),
});

const aggregateCommand = z.strictObject({
  aggregate: collection,
  pipeline: z.array(jsonObject),
  hint: hint.optional(),
});

/**
 * Reads the text from the editor as a command in Extended JSON, for example
 * { "find": "orders", "filter": { "status": "pending" }, "limit": 10 }.
 *
 * It is plain data from start to finish. Accepting mongosh syntax such as db.orders.find()
 * would mean running user input as JavaScript.
 */
export function parseMongoCommand(text: string): MongoCommand {
  const command = parseShape(parseJson(text));
  checkMongoCommand(command);
  return command;
}

function parseJson(text: string): unknown {
  try {
    // EJSON.parse also understands { "$date": "..." } and { "$oid": "..." }.
    return BSON.EJSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new AppError(400, 'INVALID_COMMAND', `The query is not valid JSON. ${reason}`);
  }
}

function parseShape(value: unknown): MongoCommand {
  if (typeof value === 'object' && value !== null) {
    if ('find' in value) return findCommand.parse(value);
    if ('countDocuments' in value) return countCommand.parse(value);
    if ('aggregate' in value) return aggregateCommand.parse(value);
  }
  throw new AppError(
    400,
    'INVALID_COMMAND',
    'The query must be a JSON object with "find", "countDocuments" or "aggregate" and a collection name.',
  );
}
