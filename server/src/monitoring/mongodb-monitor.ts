import type { Db, Document } from 'mongodb';
import type { MongoCollectionStats, MongoIndexUsage, MongoSnapshot, Optional, UnavailableReason } from '../types/monitoring.js';

const n = (value: unknown): number => {
  if (value === null || value === undefined) return 0;
  // The driver turns BSON Int32, Double and safe Longs into numbers; a Long that is left has toNumber().
  const long = value as { toNumber?: () => number };
  const number = typeof long.toNumber === 'function' ? long.toNumber() : Number(value);
  return Number.isFinite(number) ? number : 0;
};

/**
 * Why a command failed, in words. 13 is Unauthorized, 59 CommandNotFound, 115
 * CommandNotSupported. Anything else is reported as it is.
 */
export function unavailable(error: unknown): { status: 'unavailable'; reason: UnavailableReason; detail: string } {
  const code = (error as { code?: unknown }).code;
  const message = error instanceof Error ? error.message : String(error);
  if (code === 13 || /not authorized/i.test(message)) {
    return {
      status: 'unavailable',
      reason: 'permission',
      detail: 'The QLens user may not read these statistics. npm run db:seed grants it the qlensMonitoring role.',
    };
  }
  if (code === 59 || code === 115) return { status: 'unavailable', reason: 'unsupported', detail: `This MongoDB does not support the command: ${message}` };
  return { status: 'unavailable', reason: 'error', detail: message };
}

async function optional<T>(work: () => Promise<T>): Promise<Optional<T>> {
  try {
    return { status: 'available', value: await work() };
  } catch (error) {
    return unavailable(error);
  }
}

/**
 * Reads MongoDB's statistics through supported commands: dbStats, $collStats, $indexStats and
 * serverStatus. Each can fail on its own, for lack of a privilege or support, and the rest of
 * the snapshot is still returned.
 */
export async function collectMongo(db: Db): Promise<MongoSnapshot> {
  const at = new Date().toISOString();
  const names = await optional(async () =>
    (await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray()).map(({ name }) => String(name)).filter((name) => !name.startsWith('system.')).sort(),
  );

  const database = await optional(async () => {
    const stats = await db.command({ dbStats: 1, scale: 1 });
    return {
      name: db.databaseName,
      collections: n(stats.collections),
      objects: n(stats.objects),
      dataSizeBytes: n(stats.dataSize),
      storageSizeBytes: n(stats.storageSize),
      indexes: n(stats.indexes),
      indexSizeBytes: n(stats.indexSize),
    };
  });

  const collections: Optional<MongoCollectionStats[]> =
    names.status === 'available'
      ? await optional(() =>
          Promise.all(
            names.value.map(async (name) => {
              const [stats] = await db.collection(name).aggregate<Document>([{ $collStats: { storageStats: { scale: 1 } } }]).toArray();
              const storage = (stats?.storageStats ?? {}) as Document;
              const indexSizes = Object.fromEntries(Object.entries((storage.indexSizes ?? {}) as Record<string, unknown>).map(([index, size]) => [index, n(size)]));
              return {
                name,
                count: n(storage.count),
                sizeBytes: n(storage.size),
                storageSizeBytes: n(storage.storageSize),
                totalIndexSizeBytes: n(storage.totalIndexSize),
                avgObjSizeBytes: storage.avgObjSize === undefined ? null : n(storage.avgObjSize),
                indexSizes,
              };
            }),
          ),
        )
      : names;

  const indexUsage: Optional<MongoIndexUsage[]> =
    names.status === 'available'
      ? await optional(async () => {
          const usage: MongoIndexUsage[] = [];
          for (const name of names.value) {
            for (const entry of await db.collection(name).aggregate<Document>([{ $indexStats: {} }]).toArray()) {
              const accesses = (entry.accesses ?? {}) as Document;
              usage.push({
                collection: name,
                name: String(entry.name),
                ops: n(accesses.ops),
                since: accesses.since instanceof Date ? accesses.since.toISOString() : null,
              });
            }
          }
          return usage;
        })
      : names;

  const server = await optional(async () => {
    const status = await db.command({ serverStatus: 1, repl: 0, metrics: 0, locks: 0, wiredTiger: 0, tcmalloc: 0 });
    const opcounters = (status.opcounters ?? {}) as Document;
    const connections = (status.connections ?? {}) as Document;
    // The server's own clock minus its own uptime: the moment it started, which changes only on a restart.
    const localTime = status.localTime instanceof Date ? status.localTime.getTime() : Date.now();
    const uptimeMs = status.uptimeMillis !== undefined ? n(status.uptimeMillis) : n(status.uptime) * 1000;
    return {
      version: String(status.version),
      uptimeSeconds: n(status.uptime),
      startedAt: new Date(localTime - uptimeMs).toISOString(),
      connections: { current: n(connections.current), available: n(connections.available) },
      opcounters: {
        insert: n(opcounters.insert),
        query: n(opcounters.query),
        update: n(opcounters.update),
        delete: n(opcounters.delete),
        getmore: n(opcounters.getmore),
        command: n(opcounters.command),
      },
    };
  });

  return { engine: 'mongodb', at, database, collections, indexUsage, server };
}
