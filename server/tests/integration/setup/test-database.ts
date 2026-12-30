import { MongoClient, MongoServerSelectionError } from 'mongodb';
import pg from 'pg';
import { loadDatasetConfig, type DatasetConfig } from '../../../../scripts/dataset/config.js';
import { sizeFor } from '../../../../scripts/dataset/generator/generate.js';
import { defineRole, INDEX_MAINTENANCE_ROLE, MONITORING_ROLE, openMongoDataset } from '../../../../scripts/dataset/mongodb/mongodb-dataset.js';
import { openPostgresDataset } from '../../../../scripts/dataset/postgres/postgres-dataset.js';

/**
 * The integration tests run against databases of their own, in both PostgreSQL and MongoDB,
 * seeded here with the small dataset (seed 42) and dropped afterwards. Your working databases,
 * their indexes, change logs, history and benchmarks are never touched, and nothing you did in
 * them (an index left from a manual benchmark, a larger dataset) can change a test's result.
 * vitest.config.ts points POSTGRES_DB and MONGO_DB at these databases.
 */
export const TEST_DATABASE = 'qlens_integration_test';
const SEED = { sizeName: 'small', size: sizeFor(10_000), seed: 42 };

async function postgresAdmin<T>(config: DatasetConfig, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    // The maintenance database, so the test database can be dropped while nobody uses it.
    database: 'postgres',
    user: config.POSTGRES_ADMIN_USER,
    password: config.POSTGRES_ADMIN_PASSWORD,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * Runs `work` as the MongoDB administrator. If MongoDB is not running, says so and returns
 * false: the PostgreSQL tests can still run, and the MongoDB tests fail with connection errors
 * against the test database, never against the working one.
 */
async function mongoAdmin(config: DatasetConfig, work: (client: MongoClient) => Promise<void>): Promise<boolean> {
  const client = new MongoClient(`mongodb://${config.MONGO_HOST}:${config.MONGO_PORT}`, {
    auth: { username: config.MONGO_ADMIN_USER, password: config.MONGO_ADMIN_PASSWORD },
    authSource: 'admin',
    directConnection: true,
    serverSelectionTimeoutMS: 5_000,
  });
  try {
    await client.connect();
  } catch (error) {
    if (!(error instanceof MongoServerSelectionError)) throw error;
    console.warn(`MongoDB is not reachable at ${config.MONGO_HOST}:${config.MONGO_PORT}; the MongoDB integration tests will fail to connect.`);
    await client.close().catch(() => undefined);
    return false;
  }
  try {
    await work(client);
    return true;
  } finally {
    await client.close();
  }
}

/** The test database, its change log, and the test copy of the app user. Safe when absent. */
async function dropMongoTestDatabase(client: MongoClient): Promise<void> {
  await client.db(TEST_DATABASE).command({ dropAllUsersFromDatabase: 1 });
  await client.db(TEST_DATABASE).dropDatabase();
  await client.db(`${TEST_DATABASE}_meta`).dropDatabase();
}

async function setUpMongo(config: DatasetConfig): Promise<void> {
  const reachable = await mongoAdmin(config, (client) => dropMongoTestDatabase(client));
  if (!reachable) return;

  // Seeding also gives the shared maintenance and monitoring roles rights on the test database,
  // keeping their rights on the working one.
  const dataset = openMongoDataset({ ...config, MONGO_DB: TEST_DATABASE });
  try {
    await dataset.seed(SEED);
  } finally {
    await dataset.close();
  }

  // A MongoDB user signs in against the database it was created in, and QLens signs the app
  // user in against MONGO_DB. So the test database gets its own copy of the app user, with the
  // same name, password and rights as the original has on the working database.
  const user = config.MONGO_APP_USER;
  const password = process.env.MONGO_APP_PASSWORD;
  if (!user || !password) throw new Error('MONGO_APP_USER and MONGO_APP_PASSWORD must be set in .env for the MongoDB integration tests.');
  await mongoAdmin(config, async (client) => {
    await client.db(TEST_DATABASE).command({
      createUser: user,
      pwd: password,
      roles: [
        { role: 'read', db: TEST_DATABASE },
        { role: MONITORING_ROLE, db: 'admin' },
      ],
    });
  });
}

export async function setup(): Promise<void> {
  const config = loadDatasetConfig();
  await postgresAdmin(config, async (client) => {
    await client.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${TEST_DATABASE}`);
  });
  const dataset = await openPostgresDataset({ ...config, POSTGRES_DB: TEST_DATABASE });
  try {
    await dataset.seed(SEED);
  } finally {
    await dataset.close();
  }
  await setUpMongo(config);
}

export async function teardown(): Promise<void> {
  const config = loadDatasetConfig();
  await postgresAdmin(config, (client) => client.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`));
  await mongoAdmin(config, async (client) => {
    await dropMongoTestDatabase(client);
    // Takes the test database's privileges out of the shared roles again; the working
    // database's privileges are kept.
    const admin = client.db('admin');
    for (const role of [INDEX_MAINTENANCE_ROLE, MONITORING_ROLE]) {
      const { roles } = (await admin.command({ rolesInfo: role })) as { roles: unknown[] };
      if (roles.length > 0) await defineRole(admin, role, TEST_DATABASE, []);
    }
  });
}
