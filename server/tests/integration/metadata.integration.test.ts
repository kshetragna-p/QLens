import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresAdapter } from '../../src/adapters/postgres/postgres-adapter.js';
import { loadEnv } from '../../src/config/env.js';
import { PostgresMetadataStore } from '../../src/metadata/postgres-metadata-store.js';
import { collectPostgres } from '../../src/monitoring/postgres-monitor.js';
import { parsePostgresPlan } from '../../src/plans/postgres-plan-parser.js';
import type { Benchmark } from '../../src/types/benchmark.js';
import type { HistoryEntry } from '../../src/types/history.js';
import type { PlanResult } from '../../src/types/plan.js';
import { loadPlanFixture } from '../helpers/plan-fixtures.js';

// These tests write qlens_meta in the isolated test database; every record is marked and removed anyway.
const env = loadEnv();
const configured = Boolean(env.POSTGRES_META_USER && env.POSTGRES_META_PASSWORD);
const marker = `itest-${randomUUID()}`;

let store: PostgresMetadataStore;
let adapter: PostgresAdapter;
beforeAll(() => {
  adapter = new PostgresAdapter({
    host: env.POSTGRES_HOST,
    port: env.POSTGRES_PORT,
    database: env.POSTGRES_DB,
    user: env.POSTGRES_APP_USER,
    password: env.POSTGRES_APP_PASSWORD,
    poolMax: 1,
    timeoutMs: env.HEALTH_TIMEOUT_MS,
  });
  if (configured) {
    store = new PostgresMetadataStore({
      host: env.POSTGRES_HOST,
      port: env.POSTGRES_PORT,
      database: env.POSTGRES_DB,
      user: env.POSTGRES_META_USER ?? '',
      password: env.POSTGRES_META_PASSWORD ?? '',
      timeoutMs: env.HEALTH_TIMEOUT_MS,
    });
  }
});
afterAll(async () => {
  await adapter.close();
  if (configured) await store.close();
});

const plan = parsePostgresPlan(loadPlanFixture('postgres', 'seq-scan-selective').plan, 'actual');

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: randomUUID(),
    engine: 'postgres',
    action: 'explain',
    mode: 'actual',
    query: `SELECT 1 /* ${marker} */`,
    status: 'succeeded',
    at: new Date().toISOString(),
    durationMs: 1.25,
    durationMeasurement: 'application',
    databaseDurationMs: 0.5,
    rowCount: 3,
    truncated: false,
    metrics: { steps: 2, sharedHit: 10 },
    error: null,
    hasPlan: false,
    benchmarkId: null,
    ...overrides,
  };
}

describe.runIf(configured)('the qlens_meta store on a real PostgreSQL', () => {
  it('keeps history with its plan and finds it by search, and deleting removes the plan too', async () => {
    const kept = entry();
    const failed = entry({ status: 'failed', error: { code: 'QUERY_REJECTED', message: 'syntax error' }, durationMs: null, durationMeasurement: null });
    const result = { queryId: kept.id, engine: 'postgres', executedAt: kept.at, applicationDurationMs: 1, databaseDurationMs: 0.5, mode: 'actual', plan } as PlanResult;
    await store.addHistory(kept, result);
    await store.addHistory(failed, null);

    const page = await store.listHistory({ search: marker, limit: 10, offset: 0 });
    expect(page.total).toBe(2);
    expect(page.entries.find(({ id }) => id === kept.id)).toMatchObject({ hasPlan: true, rowCount: 3, metrics: { steps: 2 } });
    expect(page.entries.find(({ id }) => id === failed.id)).toMatchObject({ status: 'failed', error: { code: 'QUERY_REJECTED' } });
    expect((await store.listHistory({ search: marker, status: 'failed', limit: 10, offset: 0 })).total).toBe(1);
    expect((await store.listHistory({ search: marker, limit: 1, offset: 1 })).entries).toHaveLength(1);
    // A % in the search is a character, not a wildcard.
    expect((await store.listHistory({ search: `${marker}%`, limit: 10, offset: 0 })).total).toBe(0);

    expect((await store.getPlan(kept.id))?.plan.nodes).toHaveLength(plan.nodes.length);
    expect(await store.deleteHistory(kept.id)).toBe(true);
    expect(await store.getPlan(kept.id)).toBeNull();
    expect(await store.deleteHistory(failed.id)).toBe(true);
    expect(await store.deleteHistory(failed.id)).toBe(false);
  });

  it('keeps benchmarks by tag and links history to them', async () => {
    const id = randomUUID();
    const benchmark = {
      id,
      status: 'done',
      config: { engine: 'postgres', query: 'SELECT 1', measurement: 'database', warmupRuns: 0, measuredRuns: 5, timeoutMs: 1000, dataset: 'small', tag: `${marker}:before` },
      environment: { startedAt: new Date().toISOString() },
      finishedAt: new Date().toISOString(),
      statistics: { medianMs: 0.2 },
    } as unknown as Benchmark;
    await store.saveBenchmark(benchmark);
    const linked = entry({ action: 'benchmark', benchmarkId: id });
    await store.addHistory(linked, null);

    expect((await store.getBenchmark(id))?.statistics).toEqual({ medianMs: 0.2 });
    expect((await store.listBenchmarks({ tag: `${marker}:`, limit: 10 })).map((found) => found.id)).toEqual([id]);
    expect(await store.listBenchmarks({ tag: `${marker}:after`, limit: 10 })).toEqual([]);
    expect(await store.deleteBenchmarks(`${marker}:`)).toBe(1);
    // The history entry stays; it just no longer points at a benchmark.
    expect((await store.getHistory(linked.id))?.benchmarkId).toBeNull();
    await store.deleteHistory(linked.id);
  });

  it('saves queries once per name and engine', async () => {
    const saved = await store.saveQuery({ name: marker, engine: 'postgres', query: 'SELECT 1' });
    await expect(store.saveQuery({ name: marker, engine: 'postgres', query: 'SELECT 2' })).rejects.toMatchObject({ code: 'SAVED_QUERY_EXISTS' });
    expect((await store.listSavedQueries('postgres')).some(({ name }) => name === marker)).toBe(true);
    expect(await store.deleteSavedQuery(saved.id)).toBe(true);
  });

  it('keeps monitoring samples and prunes them by age', async () => {
    const old = new Date('2000-01-01T00:00:00Z');
    await store.addSample({ engine: 'postgres', at: old.toISOString(), sample: { marker } });
    expect(await store.listSamples('postgres', new Date('1999-12-31T00:00:00Z'))).toContainEqual(expect.objectContaining({ sample: { marker } }));
    await store.pruneSamples(new Date('2000-01-02T00:00:00Z'));
    expect((await store.listSamples('postgres', new Date('1999-12-31T00:00:00Z'))).filter(({ at }) => at < '2000-01-02')).toEqual([]);
  });
});

describe('PostgreSQL statistics read by the application user', () => {
  it('reports real sizes, counters and connections', async () => {
    await adapter.runQuery('SELECT count(*) FROM orders', { maxRows: 1, timeoutMs: 5000 });
    const snapshot = await adapter.readStatistics((client) => collectPostgres(client), 5000);
    expect(snapshot.database.name).toBe(env.POSTGRES_DB);
    expect(snapshot.database.sizeBytes).toBeGreaterThan(1_000_000);
    expect(snapshot.connections.total).toBeGreaterThanOrEqual(1);
    expect(snapshot.counters.xactCommit).toBeGreaterThan(0);
    const orders = snapshot.tables.find(({ schema, name }) => schema === 'shop' && name === 'orders');
    expect(orders?.liveRows).toBeGreaterThan(0);
    expect(orders?.totalBytes).toBeGreaterThanOrEqual((orders?.tableBytes ?? 0) + (orders?.indexBytes ?? 0));
    expect(snapshot.indexes.some(({ name }) => name === 'orders_pkey')).toBe(true);
    expect(['available', 'unavailable']).toContain(snapshot.statements.status);
  });
});

describe('monitoring figures checked against PostgreSQL itself', () => {
  it('counts the sequential scans a query makes, and reports the real sizes', async () => {
    const read = () => adapter.readStatistics((client) => collectPostgres(client), 5000);
    const scans = (snapshot: Awaited<ReturnType<typeof read>>) => snapshot.tables.find(({ name }) => name === 'payments')?.seqScan ?? 0;
    const before = await read();
    for (let run = 0; run < 3; run += 1) await adapter.runQuery('SELECT count(*) FROM payments WHERE amount_cents < 0', { maxRows: 1, timeoutMs: 5000 });
    // The statistics collector publishes counters when a session's transaction ends, so poll.
    await expect.poll(async () => scans(await read()) - scans(before), { timeout: 5000, interval: 200 }).toBeGreaterThanOrEqual(3);

    const admin = new pg.Client({ host: env.POSTGRES_HOST, port: env.POSTGRES_PORT, database: env.POSTGRES_DB, user: process.env.POSTGRES_ADMIN_USER, password: process.env.POSTGRES_ADMIN_PASSWORD });
    await admin.connect();
    try {
      const { rows } = await admin.query<{ size: string; payments: string }>(
        `SELECT pg_database_size(current_database())::text AS size, pg_total_relation_size('shop.payments')::text AS payments`,
      );
      const after = await read();
      // Sizes can grow by a page or two between the two reads (statistics, hint bits), never shrink.
      expect(after.database.sizeBytes).toBeGreaterThanOrEqual(Number(rows[0]?.size) - 8192 * 16);
      expect(after.database.sizeBytes).toBeLessThanOrEqual(Number(rows[0]?.size) + 8192 * 16);
      expect(after.tables.find(({ name }) => name === 'payments')?.totalBytes).toBe(Number(rows[0]?.payments));
    } finally {
      await admin.end();
    }
  });
});
