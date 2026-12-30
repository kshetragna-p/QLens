import { MongoClient, type Collection, type Db, type Document } from 'mongodb';
import { COLLECTIONS } from '../../../database/mongodb/collections.js';
import type { DatasetConfig } from '../config.js';
import { generateDataset } from '../generator/generate.js';
import type { DatasetManager, DatasetReport, DatasetRequest } from '../types.js';
import { toCustomerDocument, toOrderDocument, toProductDocument } from './documents.js';
import { INTEGRITY_CHECKS } from './integrity-checks.js';

interface NumberedDocument extends Document {
  _id: number;
}

interface LoadRecord {
  size: string;
  seed: number;
  orders: number;
  loadedAt: Date;
}

export function openMongoDataset(config: DatasetConfig): DatasetManager {
  const client = new MongoClient(`mongodb://${config.MONGO_HOST}:${config.MONGO_PORT}`, {
    auth: { username: config.MONGO_ADMIN_USER, password: config.MONGO_ADMIN_PASSWORD },
    authSource: 'admin',
    directConnection: true,
    serverSelectionTimeoutMS: 5_000,
  });
  const shop = client.db(config.MONGO_DB);
  // A separate database: the application user has rights on the shop only, so a query
  // typed in the workbench cannot reach QLens's own data.
  const loads = client.db(`${config.MONGO_DB}_meta`).collection<LoadRecord>('dataset_loads');

  return {
    async seed(request) {
      await dropDataset(shop);
      await recordRemovedIndexes(client.db(`${config.MONGO_DB}_meta`));
      await createCollections(shop);
      await loadDocuments(shop, request);
      await createUniqueIndexes(shop);
      await prepareIndexChangeLog(client.db(`${config.MONGO_DB}_meta`));
      if (config.MONGO_MAINT_USER && config.MONGO_MAINT_PASSWORD) {
        await grantIndexMaintenance(client.db('admin'), config.MONGO_DB, config.MONGO_MAINT_USER, config.MONGO_MAINT_PASSWORD);
      }
      if (config.MONGO_APP_USER) await grantMonitoring(client, config.MONGO_DB, config.MONGO_APP_USER);
      const { sizeName, size, seed } = request;
      await loads.insertOne({ size: sizeName, seed, orders: size.orders, loadedAt: new Date() });
    },
    async reset() {
      await dropDataset(shop);
      await recordRemovedIndexes(client.db(`${config.MONGO_DB}_meta`));
    },
    inspect: () => inspect(shop, loads),
    close: () => client.close(),
  };
}

/** Dropping a collection also drops its indexes. Only the three known names are touched. */
async function dropDataset(db: Db): Promise<void> {
  for (const { name } of COLLECTIONS) await db.collection(name).drop();
}

/** The same text as the server writes for an index removed outside QLens. */
export const REMOVED_WITH_DATASET =
  '-- Not run by QLens: the index no longer existed, so it was removed another way (for example by npm run db:seed).';

/**
 * Dropping the collections removed every index QLens had created, without QLens. The change
 * log is told, so that an index created later under one of those names, by anyone else, is
 * not taken for QLens's own and cannot be dropped from the page.
 */
async function recordRemovedIndexes(meta: Db): Promise<void> {
  const log = meta.collection('index_changes');
  const created = await log
    .aggregate<{ _id: { target: string; name: string }; action: string; columns: unknown }>([
      { $match: { succeeded: true } },
      { $sort: { _id: 1 } },
      { $group: { _id: { target: '$target', name: '$indexName' }, action: { $last: '$action' }, columns: { $last: '$columns' } } },
      { $match: { action: 'create' } },
    ])
    .toArray();
  if (created.length === 0) return;
  const changedAt = new Date();
  await log.insertMany(
    created.map(({ _id, columns }) => ({
      action: 'drop', indexName: _id.name, target: _id.target, columns, command: REMOVED_WITH_DATASET,
      succeeded: true, errorMessage: null, durationMs: null, changedAt,
    })),
  );
}

async function createCollections(db: Db): Promise<void> {
  for (const { name, schema } of COLLECTIONS) {
    await db.createCollection(name, { validator: { $jsonSchema: schema } });
  }
}

async function loadDocuments(db: Db, { size, seed }: DatasetRequest): Promise<void> {
  const dataset = generateDataset(size, seed);
  await insertAll(db.collection('customers'), dataset.customers.map(toCustomerDocument));
  await insertAll(db.collection('products'), dataset.products.map(toProductDocument));
  for (const batch of dataset.orderBatches()) {
    await insertAll(db.collection('orders'), batch.map(toOrderDocument));
  }
}

async function insertAll(
  collection: Collection<NumberedDocument>,
  documents: NumberedDocument[],
): Promise<void> {
  // The driver splits this into messages the server accepts. Unordered means one failed
  // document would not hold up the rest, although any failure still raises an error.
  await collection.insertMany(documents, { ordered: false });
}

/** Built after loading, for the same reason as in PostgreSQL. */
async function createUniqueIndexes(db: Db): Promise<void> {
  for (const { name, uniqueField } of COLLECTIONS) {
    if (uniqueField) await db.collection(name).createIndex({ [uniqueField]: 1 }, { unique: true });
  }
}

/** Kept in QLens's own database, where a dataset reset cannot reach it. */
async function prepareIndexChangeLog(meta: Db): Promise<void> {
  const existing = await meta.listCollections({ name: 'index_changes' }, { nameOnly: true }).toArray();
  if (existing.length === 0) await meta.createCollection('index_changes');
}

export const INDEX_MAINTENANCE_ROLE = 'qlensIndexMaintenance';

/**
 * A role with exactly the actions the index controls need: create, drop and list indexes in
 * the shop, and read and add entries in the change log. It cannot read or change documents.
 * Roles that span databases must be defined in "admin".
 */
export const MONITORING_ROLE = 'qlensMonitoring';

/**
 * Lets the read-only app user see statistics for the Monitoring section: serverStatus for
 * operation counters and connections, and indexStats for index use. Neither shows document
 * contents. The app user was created in the shop database by the container's init script.
 */
async function grantMonitoring(client: MongoClient, database: string, user: string): Promise<void> {
  const admin = client.db('admin');
  await defineRole(admin, MONITORING_ROLE, database, [
    { resource: { cluster: true }, actions: ['serverStatus'] },
    { resource: { db: database, collection: '' }, actions: ['indexStats', 'collStats', 'dbStats'] },
  ]);
  // The user lives in the database the init script created it in, which is not necessarily
  // the one being seeded (the dataset tests seed a database of their own).
  const { users } = (await admin.command({ usersInfo: { forAllDBs: true } })) as { users: { user: string; db: string }[] };
  const home = users.find((found) => found.user === user)?.db;
  if (!home) throw new Error(`The MongoDB user ${user} does not exist. Start the containers with npm run db:up first.`);
  await client.db(home).command({ grantRolesToUser: user, roles: [{ role: MONITORING_ROLE, db: 'admin' }] });
}

export interface Privilege {
  resource: { db?: string; collection?: string; cluster?: true };
  actions: string[];
}

/**
 * Creates a role, or adds this database's privileges to it. Privileges on other databases are
 * kept, so seeding a test database never takes the rights away from the working one.
 */
export async function defineRole(admin: Db, role: string, database: string, privileges: Privilege[]): Promise<void> {
  const { roles } = (await admin.command({ rolesInfo: role, showPrivileges: true })) as { roles: { privileges: Privilege[] }[] };
  const existing = roles[0];
  if (!existing) {
    await admin.command({ createRole: role, privileges, roles: [] });
    return;
  }
  const replaced = new Set(privileges.map(({ resource }) => JSON.stringify(resource)));
  const ownDatabase = (resource: Privilege['resource']) => resource.db === database || resource.db === `${database}_meta`;
  const kept = existing.privileges.filter(({ resource }) => !replaced.has(JSON.stringify(resource)) && !ownDatabase(resource));
  await admin.command({ updateRole: role, privileges: [...kept, ...privileges], roles: [] });
}

async function grantIndexMaintenance(admin: Db, database: string, user: string, password: string): Promise<void> {
  const privileges = [
    { resource: { db: database, collection: '' }, actions: ['createIndex', 'dropIndex', 'listIndexes', 'listCollections'] },
    { resource: { db: `${database}_meta`, collection: 'index_changes' }, actions: ['find', 'insert'] },
  ];
  await defineRole(admin, INDEX_MAINTENANCE_ROLE, database, privileges);

  const grant = [{ role: INDEX_MAINTENANCE_ROLE, db: 'admin' }];
  const { users } = (await admin.command({ usersInfo: user })) as { users: unknown[] };
  await admin.command(
    users.length > 0 ? { updateUser: user, pwd: password, roles: grant } : { createUser: user, pwd: password, roles: grant },
  );
}

async function inspect(db: Db, loads: Collection<LoadRecord>): Promise<DatasetReport> {
  const existing = await db.listCollections({}, { nameOnly: true }).toArray();
  const names = COLLECTIONS.map(({ name }) => name).filter((name) =>
    existing.some((collection) => collection.name === name),
  );

  const report: DatasetReport = { load: await readLastLoad(loads), tables: [], checks: [] };
  if (names.length === 0) return report;

  // dbHash is MongoDB's own fingerprint. It is what replica set members use to compare data.
  const { collections: hashes } = (await db.command({ dbHash: 1, collections: names })) as Document & {
    collections: Record<string, string>;
  };

  for (const name of names) {
    const collection = db.collection(name);
    const stats = await collection.aggregate([{ $collStats: { storageStats: {} } }]).next();
    const storage = (stats?.storageStats ?? {}) as Record<string, number>;
    const indexes = await collection.indexes();
    report.tables.push({
      name,
      exactRows: await collection.countDocuments(),
      estimatedRows: await collection.estimatedDocumentCount(),
      totalBytes: Number(storage.storageSize ?? 0) + Number(storage.totalIndexSize ?? 0),
      indexes: indexes.map((index) => index.name ?? '').sort(),
      fingerprint: hashes[name] ?? '',
    });
  }

  for (const check of INTEGRITY_CHECKS) {
    report.checks.push({ name: check.name, violations: await check.count(db) });
  }
  return report;
}

async function readLastLoad(loads: Collection<LoadRecord>): Promise<DatasetReport['load']> {
  const last = await loads.findOne({}, { sort: { loadedAt: -1 } });
  return last ? { size: last.size, seed: last.seed, loadedAt: last.loadedAt } : undefined;
}
