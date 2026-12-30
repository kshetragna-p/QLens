import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDatasetConfig } from '../../dataset/config.js';
import { sizeFor } from '../../dataset/generator/generate.js';
import { openPostgresDataset, REMOVED_WITH_DATASET } from '../../dataset/postgres/postgres-dataset.js';
import type { DatasetManager } from '../../dataset/types.js';

// Runs in a database of its own, so your loaded dataset and QLens's data are not touched.
const TEST_DATABASE = 'qlens_dataset_test';
const config = loadDatasetConfig();
const connect = (database: string) =>
  new pg.Client({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    database,
    user: config.POSTGRES_ADMIN_USER,
    password: config.POSTGRES_ADMIN_PASSWORD,
  });

const request = { sizeName: 'test', size: sizeFor(2_000), seed: 42 };
const admin = connect(config.POSTGRES_DB);
const direct = connect(TEST_DATABASE);
let dataset: DatasetManager;

beforeAll(async () => {
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE}`);
  await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
  await direct.connect();
  dataset = await openPostgresDataset({ ...config, POSTGRES_DB: TEST_DATABASE });
});
afterAll(async () => {
  await dataset.close();
  await direct.end();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE}`);
  await admin.end();
});

const fingerprints = async () => (await dataset.inspect()).tables.map((table) => [table.name, table.fingerprint]);

describe('the PostgreSQL dataset', () => {
  it('has the expected counts, statistics and integrity', async () => {
    await dataset.seed(request);
    const report = await dataset.inspect();

    const counts = Object.fromEntries(report.tables.map(({ name, exactRows }) => [name, exactRows]));
    expect(counts).toMatchObject({ categories: 40, customers: 400, products: 100, orders: 2_000 });
    // ANALYZE ran, so no estimate is missing.
    expect(report.tables.every(({ estimatedRows, exactRows }) => estimatedRows === exactRows)).toBe(true);
    expect(report.checks.filter(({ violations }) => violations !== 0)).toEqual([]);
    expect(report.load).toMatchObject({ size: 'test', seed: 42 });
  });

  it('has only the essential indexes', async () => {
    const { tables } = await dataset.inspect();
    expect(tables.flatMap(({ indexes }) => indexes).sort()).toEqual([
      'shop.categories_name_key', 'shop.categories_pkey', 'shop.customers_email_key', 'shop.customers_pkey',
      'shop.order_items_pkey', 'shop.orders_pkey', 'shop.payments_pkey', 'shop.products_pkey', 'shop.products_sku_key',
    ]);
  });

  it('is identical after seeding again, and different with another seed', async () => {
    const first = await fingerprints();
    await dataset.seed(request);
    expect(await fingerprints()).toEqual(first);
    await dataset.seed({ ...request, seed: 7 });
    expect(await fingerprints()).not.toEqual(first);
  });

  it.each([
    ['an order for a missing customer', 'UPDATE shop.orders SET customer_id = 999999 WHERE id = 1', '23503'],
    ['deleting a customer who has orders', 'DELETE FROM shop.customers WHERE id = (SELECT customer_id FROM shop.orders LIMIT 1)', '23503'],
    ['a repeated email', 'UPDATE shop.customers SET email = (SELECT email FROM shop.customers WHERE id = 2) WHERE id = 1', '23505'],
    ['an unknown status', `UPDATE shop.orders SET status = 'lost' WHERE id = 1`, '23514'],
    ['a negative price', 'UPDATE shop.products SET price_cents = -1 WHERE id = 1', '23514'],
    ['a captured payment with no time', `UPDATE shop.payments SET status = 'captured', paid_at = NULL WHERE id = 1`, '23514'],
  ])('rejects %s', async (_name, sql, code) => {
    await expect(direct.query(sql)).rejects.toMatchObject({ code });
  });

  it('keeps the previous dataset if loading fails half way', async () => {
    const before = await fingerprints();
    await expect(dataset.seed({ ...request, size: { orders: 10, customers: 0, products: 5 } })).rejects.toThrow();
    expect(await fingerprints()).toEqual(before);
  });

  it('keeps query history when the dataset is reset or seeded again', async () => {
    await direct.query(
      `INSERT INTO qlens_meta.query_history (id, engine, action, query_text, executed_at, status)
       VALUES (gen_random_uuid(), 'postgres', 'run', 'SELECT 1 -- dataset test', now(), 'succeeded')`,
    );
    await direct.query('CREATE INDEX extra ON shop.orders (customer_id)');
    const history = async () =>
      (await direct.query<{ query_text: string }>(`SELECT query_text FROM qlens_meta.query_history WHERE query_text = 'SELECT 1 -- dataset test'`)).rows;

    await dataset.reset();
    expect((await dataset.inspect()).tables).toEqual([]);
    expect(await history()).toEqual([{ query_text: 'SELECT 1 -- dataset test' }]);

    await dataset.seed(request);
    expect(await history()).toEqual([{ query_text: 'SELECT 1 -- dataset test' }]);
    // An index added while experimenting is gone, so every experiment starts the same way.
    expect((await dataset.inspect()).tables.flatMap(({ indexes }) => indexes)).not.toContain('shop.extra');
  });

  it.runIf(config.POSTGRES_META_USER && config.POSTGRES_META_PASSWORD)('lets the metadata user write QLens records and nothing else', async () => {
    const meta = new pg.Client({
      host: config.POSTGRES_HOST,
      port: config.POSTGRES_PORT,
      database: TEST_DATABASE,
      user: config.POSTGRES_META_USER,
      password: config.POSTGRES_META_PASSWORD,
    });
    await meta.connect();
    try {
      const saved = await meta.query<{ id: string }>(
        `INSERT INTO qlens_meta.saved_queries (name, engine, query_text) VALUES ('grant test', 'postgres', 'SELECT 1') RETURNING id`,
      );
      await meta.query('DELETE FROM qlens_meta.saved_queries WHERE id = $1', [saved.rows[0]?.id]);
      await meta.query(`INSERT INTO qlens_meta.monitoring_samples (engine, sampled_at, sample) VALUES ('postgres', now(), '{}')`);
      await expect(meta.query('SELECT 1 FROM shop.orders LIMIT 1')).rejects.toMatchObject({ code: '42501' });
      await expect(meta.query('SELECT 1 FROM qlens_meta.index_changes LIMIT 1')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await meta.end();
    }
  });

  it('records in the change log that reloading removed the indexes QLens created', async () => {
    const log = (name: string) =>
      direct.query<{ action: string; command: string }>(`SELECT action, command FROM qlens_meta.index_changes WHERE index_name = $1 ORDER BY id`, [name]);
    await direct.query(`INSERT INTO qlens_meta.index_changes (action, index_name, table_name, columns, command, succeeded)
      VALUES ('create', 'qlens_orders_reload_idx', 'orders', '[{"name":"status","order":"asc"}]', 'CREATE INDEX ...', true),
             ('create', 'qlens_orders_dropped_idx', 'orders', '[]', 'CREATE INDEX ...', true),
             ('drop', 'qlens_orders_dropped_idx', 'orders', '[]', 'DROP INDEX ...', true)`);

    await dataset.seed(request);
    expect((await log('qlens_orders_reload_idx')).rows).toEqual([
      { action: 'create', command: 'CREATE INDEX ...' },
      { action: 'drop', command: REMOVED_WITH_DATASET },
    ]);
    // Already dropped by QLens: nothing to add.
    expect((await log('qlens_orders_dropped_idx')).rows.map(({ action }) => action)).toEqual(['create', 'drop']);
    // Nothing more to record the next time.
    await dataset.reset();
    expect((await log('qlens_orders_reload_idx')).rows).toHaveLength(2);
    await direct.query(`DELETE FROM qlens_meta.index_changes WHERE index_name IN ('qlens_orders_reload_idx', 'qlens_orders_dropped_idx')`);
    await dataset.seed(request);
  });

  it('can be reset twice', async () => {
    await dataset.reset();
    await expect(dataset.reset()).resolves.toBeUndefined();
  });
});
