import { performance } from 'node:perf_hooks';
import { BSON, type Db, type Document } from 'mongodb';
import type { MongoCommand } from '../../types/mongo-command.js';
import type { PlanMode } from '../../types/plan.js';
import { QueryTimeoutError } from '../../utils/app-error.js';
import { collectionsUsedBy } from '../../validators/mongo-operators.validator.js';
import { toQueryError } from './mongodb-errors.js';
import { checkCollectionsExist } from './query-runner.js';

const GRACE_MS = 1_000;

/** queryPlanner chooses a plan without running it. executionStats runs it and measures. */
const VERBOSITY: Record<PlanMode, string> = { estimated: 'queryPlanner', actual: 'executionStats' };

/** Runs MongoDB's explain command on a validated command. */
export async function explainMongoCommand(db: Db, command: MongoCommand, mode: PlanMode, timeoutMs: number) {
  const signal = AbortSignal.timeout(timeoutMs + GRACE_MS);
  try {
    await checkCollectionsExist(db, collectionsUsedBy(command), { maxTimeMS: timeoutMs, signal });
    const startedAt = performance.now();
    const raw = await db.command({ explain: toExplainable(command, timeoutMs), verbosity: VERBOSITY[mode] }, { signal });
    const durationMs = performance.now() - startedAt;
    // Extended JSON keeps 64-bit numbers, dates and object IDs readable after JSON.stringify.
    return { raw: JSON.parse(BSON.EJSON.stringify(raw, { relaxed: true })) as Document, durationMs };
  } catch (error) {
    throw signal.aborted ? new QueryTimeoutError(timeoutMs) : toQueryError(error, timeoutMs);
  }
}

/**
 * The command document to explain. maxTimeMS goes inside it, where find and aggregate accept
 * it. countDocuments is not a server command: the driver sends this aggregation, so this is
 * what runs and what is explained.
 */
export function toExplainable(command: MongoCommand, timeoutMs: number): Document {
  if ('find' in command) return { ...command, maxTimeMS: timeoutMs };
  if ('aggregate' in command) return { ...command, cursor: {}, maxTimeMS: timeoutMs };

  const { countDocuments, filter, skip, limit, hint } = command;
  const pipeline: Document[] = [{ $match: filter }];
  if (skip !== undefined) pipeline.push({ $skip: skip });
  if (limit !== undefined) pipeline.push({ $limit: limit });
  pipeline.push({ $group: { _id: 1, n: { $sum: 1 } } });
  return { aggregate: countDocuments, pipeline, cursor: {}, ...(hint && { hint }), maxTimeMS: timeoutMs };
}
