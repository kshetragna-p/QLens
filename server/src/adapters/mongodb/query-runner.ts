import { performance } from 'node:perf_hooks';
import { BSON, type AbstractCursor, type Db, type Document, type Sort } from 'mongodb';
import type {
  AggregateCommand,
  CountCommand,
  FindCommand,
  MongoCommand,
} from '../../types/mongo-command.js';
import type { AdapterResult, MongoDocuments, QueryLimits } from '../../types/query.js';
import { QueryRejectedError, QueryTimeoutError } from '../../utils/app-error.js';
import { BoundedResult } from '../../utils/bounded-result.js';
import { clip } from '../../utils/clip.js';
import { collectionsUsedBy } from '../../validators/mongo-operators.validator.js';
import { toQueryError } from './mongodb-errors.js';

/** Extra time for the server's own timeout to act before this process gives up on it. */
const GRACE_MS = 1_000;

export interface ReadOptions {
  maxTimeMS: number;
  signal: AbortSignal;
}

/**
 * Runs one validated command and reads at most `maxRows` documents. The database user has
 * the "read" role only, and maxTimeMS stops the command inside MongoDB.
 */
export async function runMongoCommand(
  db: Db,
  command: MongoCommand,
  limits: QueryLimits,
): Promise<AdapterResult<MongoDocuments>> {
  // Covers a server that stopped replying, when its own maxTimeMS cannot help.
  const signal = AbortSignal.timeout(limits.timeoutMs + GRACE_MS);
  const options = { maxTimeMS: limits.timeoutMs, signal };

  try {
    await checkCollectionsExist(db, collectionsUsedBy(command), options);
    return 'countDocuments' in command
      ? await runCount(db, command, options)
      : await runCursor(db, command, limits.maxRows, options);
  } catch (error) {
    throw signal.aborted ? new QueryTimeoutError(limits.timeoutMs) : toQueryError(error, limits.timeoutMs);
  }
}

/**
 * MongoDB answers a query on a misspelled collection with no documents and no error, and
 * does the same for a misspelled collection inside $lookup.
 */
export async function checkCollectionsExist(db: Db, names: string[], options: ReadOptions): Promise<void> {
  const found = await db.listCollections({ name: { $in: names } }, { nameOnly: true, ...options }).toArray();
  const missing = names.find((name) => !found.some((collection) => collection.name === name));
  if (missing !== undefined) {
    throw new QueryRejectedError(`Collection "${missing}" does not exist.`, { code: 'NamespaceNotFound' });
  }
}

async function runCount(
  db: Db,
  command: CountCommand,
  options: ReadOptions,
): Promise<AdapterResult<MongoDocuments>> {
  const { countDocuments, filter, ...rest } = command;
  const startedAt = performance.now();
  const count = await db.collection(countDocuments).countDocuments(filter, { ...rest, ...options });
  const durationMs = performance.now() - startedAt;
  return { engine: 'mongodb', durationMs, truncated: false, truncationReason: null, documents: [{ count }] };
}

async function runCursor(
  db: Db,
  command: FindCommand | AggregateCommand,
  maxRows: number,
  options: ReadOptions,
): Promise<AdapterResult<MongoDocuments>> {
  // One document more than needed tells us whether the result was cut short.
  const cursor = openCursor(db, command, { ...options, batchSize: maxRows + 1 });
  const result = new BoundedResult<Record<string, unknown>>(maxRows);

  try {
    const startedAt = performance.now();
    for (;;) {
      const document = await cursor.next();
      if (!document || !result.add(toExtendedJson(document))) break;
    }
    const durationMs = performance.now() - startedAt;
    const { truncated, truncationReason, items: documents } = result;
    return { engine: 'mongodb', durationMs, truncated, truncationReason, documents };
  } finally {
    // Frees the cursor on the server when documents are left over. After a failure there may
    // be no server to tell, so an error here adds nothing.
    await cursor.close().catch(() => undefined);
  }
}

function openCursor(
  db: Db,
  command: FindCommand | AggregateCommand,
  options: ReadOptions & { batchSize: number },
): AbstractCursor<Document> {
  if ('find' in command) {
    const { find, filter, sort, ...rest } = command;
    return db.collection(find).find(filter, { ...rest, ...(sort && { sort: sort as Sort }), ...options });
  }
  const { aggregate, pipeline, ...rest } = command;
  return db.collection(aggregate).aggregate(pipeline, { ...rest, ...options });
}

function toExtendedJson(document: Document): Record<string, unknown> {
  const text = BSON.EJSON.stringify(document, { relaxed: true });
  return JSON.parse(text, (_key, value: unknown) =>
    typeof value === 'string' ? clip(value) : value,
  ) as Record<string, unknown>;
}
