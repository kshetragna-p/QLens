import type { Db, Document } from 'mongodb';
import type { MongoCollection } from '../../types/schema.js';
import { inferFields } from './infer-fields.js';

const SAMPLE_SIZE = 100;

/** Counting reads the whole collection, so it is allowed more time than the rest. */
const COUNT_TIMEOUT_MS = 30_000;

interface ReadOptions {
  timeoutMs: number;
  countExactly: boolean;
}

export async function readMongoCollections(db: Db, options: ReadOptions): Promise<MongoCollection[]> {
  const infos = await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray();
  const names = infos
    .map(({ name }) => name)
    .filter((name) => !name.startsWith('system.'))
    .sort();
  return Promise.all(names.map((name) => readCollection(db, name, options)));
}

async function readCollection(
  db: Db,
  name: string,
  { timeoutMs, countExactly }: ReadOptions,
): Promise<MongoCollection> {
  const collection = db.collection(name);
  const options = { maxTimeMS: timeoutMs };

  const [stats, indexes, sample, exact] = await Promise.all([
    collection.aggregate<Document>([{ $collStats: { storageStats: {} } }], options).next(),
    collection.listIndexes(options).toArray() as Promise<Document[]>,
    collection
      .aggregate<Document>([{ $sample: { size: SAMPLE_SIZE } }], { ...options, promoteValues: false })
      .toArray(),
    countExactly ? collection.countDocuments({}, { maxTimeMS: COUNT_TIMEOUT_MS }) : null,
  ]);
  const storage = (stats?.storageStats ?? {}) as Record<string, unknown>;

  return {
    name,
    documentCount: { estimated: Number(storage.count ?? 0), exact },
    totalBytes: Number(storage.storageSize ?? 0) + Number(storage.totalIndexSize ?? 0),
    sampledDocuments: sample.length,
    fields: inferFields(sample),
    indexes: indexes.map((index) => ({
      name: String(index.name),
      keys: index.key as Record<string, unknown>,
      // MongoDB does not set the flag on _id, although that index is always unique.
      unique: index.unique === true || index.name === '_id_',
      partial: index.partialFilterExpression !== undefined,
      sparse: index.sparse === true,
    })),
  };
}
