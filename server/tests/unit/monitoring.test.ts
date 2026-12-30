import { describe, expect, it, vi } from 'vitest';
import { MemoryMetadataStore } from '../../src/metadata/memory-metadata-store.js';
import type { StoredSample } from '../../src/metadata/metadata-store.js';
import { collectMongo, unavailable } from '../../src/monitoring/mongodb-monitor.js';
import { rateSeries, toSample } from '../../src/monitoring/rates.js';
import { MonitoringService } from '../../src/services/monitoring.service.js';
import type { PostgresSnapshot } from '../../src/types/monitoring.js';

function pgSnapshot(at: string, counters: Partial<PostgresSnapshot['counters']>, statsReset: string | null = null): PostgresSnapshot {
  return {
    engine: 'postgres',
    at,
    database: { name: 'qlens', version: '17', sizeBytes: 1000, maxConnections: 100, statsReset },
    connections: { total: 3, active: 1, idle: 2, idleInTransaction: 0, other: 0, hidden: 0 },
    counters: { xactCommit: 0, xactRollback: 0, blksRead: 0, blksHit: 0, tupReturned: 0, tupFetched: 0, tupInserted: 0, tupUpdated: 0, tupDeleted: 0, tempFiles: 0, tempBytes: 0, deadlocks: 0, seqScan: 0, idxScan: 0, ...counters },
    tables: [],
    indexes: [],
    statements: { status: 'unavailable', reason: 'not-installed', detail: '' },
  };
}

const stored = (snapshot: PostgresSnapshot): StoredSample => ({ engine: 'postgres', at: snapshot.at, sample: toSample(snapshot) as unknown as Record<string, unknown> });

describe('rates from successive samples', () => {
  it('divide the change in each counter by the seconds between samples', () => {
    const [point] = rateSeries(
      [
        stored(pgSnapshot('2026-12-22T10:00:00Z', { xactCommit: 100, blksHit: 900, blksRead: 100, seqScan: 5 })),
        stored(pgSnapshot('2026-12-22T10:00:10Z', { xactCommit: 150, blksHit: 1890, blksRead: 110, seqScan: 7 })),
      ],
      10_000,
    );
    expect(point).toMatchObject({ intervalSeconds: 10, gauges: { connections: 3, activeConnections: 1, sizeBytes: 1000 } });
    expect(point?.rates.commitsPerSecond).toBe(5);
    expect(point?.rates.seqScansPerSecond).toBeCloseTo(0.2, 12);
    // 990 hits and 10 reads in the interval: 99%, not the cumulative 90% or 94.5%.
    expect(point?.rates.hitRatio).toBeCloseTo(0.99, 12);
  });

  it('give no rate across a reset, a counter going down, or a gap', () => {
    const series = rateSeries(
      [
        stored(pgSnapshot('2026-12-22T10:00:00Z', { xactCommit: 100 })),
        stored(pgSnapshot('2026-12-22T10:00:10Z', { xactCommit: 200 }, '2026-12-22T10:00:05Z')),
        stored(pgSnapshot('2026-12-22T10:00:20Z', { xactCommit: 50 }, '2026-12-22T10:00:05Z')),
        stored(pgSnapshot('2026-12-22T10:05:00Z', { xactCommit: 60 }, '2026-12-22T10:00:05Z')),
      ],
      10_000,
    );
    expect(series.map(({ rates }) => rates.commitsPerSecond)).toEqual([null, null, null]);
  });

  it('give no hit ratio for an idle interval', () => {
    const [point] = rateSeries([stored(pgSnapshot('2026-12-22T10:00:00Z', {})), stored(pgSnapshot('2026-12-22T10:00:10Z', {}))], 10_000);
    expect(point?.rates.hitRatio).toBeNull();
    expect(point?.rates.commitsPerSecond).toBe(0);
  });
});

describe('the monitoring service', () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 11, 22, 10, 0, seconds)).toISOString();

  it('collects on the first request and reports rates from stored samples', async () => {
    let clock = Date.UTC(2026, 11, 22, 10, 0, 0);
    let commits = 0;
    const collect = vi.fn(() => Promise.resolve(pgSnapshot(new Date(clock).toISOString(), { xactCommit: (commits += 20) })));
    const service = new MonitoringService({ postgres: collect, mongodb: vi.fn() }, new MemoryMetadataStore(), { running: null }, { intervalMs: 10_000, retentionMs: 60_000, idleStopMs: 60_000, memorySamples: 10 }, () => clock);
    const first = await service.report('postgres');
    expect(first).toMatchObject({ status: 'ok', sampling: { state: 'active', storage: 'memory', samples: 1 }, series: [] });
    clock += 10_000;
    await service.sample('postgres');
    const second = await service.report('postgres');
    expect(second.series.map(({ rates }) => rates.commitsPerSecond)).toEqual([2]);
    service.close();
    expect(at(0)).toBe('2026-12-22T10:00:00.000Z');
  });

  it('pauses while a benchmark runs, and reports a failed collection', async () => {
    const activity: { running: string | null } = { running: 'a benchmark' };
    const collect = vi.fn(() => Promise.reject(new Error('connection refused')));
    const service = new MonitoringService({ postgres: collect, mongodb: vi.fn() }, new MemoryMetadataStore(), activity);
    expect((await service.report('postgres')).sampling.state).toBe('paused');
    expect(collect).not.toHaveBeenCalled();
    activity.running = null;
    const report = await service.report('postgres');
    expect(report).toMatchObject({ status: 'unavailable', error: { message: 'connection refused' }, latest: null });
    service.close();
  });

  it('falls back to its memory when the store cannot be read', async () => {
    const store = new MemoryMetadataStore();
    store.listSamples = () => Promise.reject(new Error('down'));
    const service = new MonitoringService({ postgres: () => Promise.resolve(pgSnapshot(new Date().toISOString(), {})), mongodb: vi.fn() }, store, { running: null });
    expect((await service.report('postgres')).sampling.samples).toBe(1);
    service.close();
  });
});

describe('MongoDB statistics', () => {
  const unauthorized = Object.assign(new Error('not authorized on admin to execute command { serverStatus: 1 }'), { code: 13 });

  function fakeDb(options: { serverStatus?: 'denied' | 'ok'; indexStats?: 'denied' | 'ok' }) {
    const collection = (name: string) => ({
      aggregate: (pipeline: Record<string, unknown>[]) => ({
        toArray: () => {
          if ('$indexStats' in (pipeline[0] ?? {})) {
            return options.indexStats === 'denied' ? Promise.reject(unauthorized) : Promise.resolve([{ name: '_id_', accesses: { ops: 12, since: new Date('2026-12-22T09:00:00Z') } }]);
          }
          return Promise.resolve([{ storageStats: { count: name === 'orders' ? 10_000 : 2000, size: 4096, storageSize: 8192, totalIndexSize: 1024, avgObjSize: 400, indexSizes: { _id_: 1024 } } }]);
        },
      }),
    });
    return {
      databaseName: 'qlens',
      listCollections: () => ({ toArray: () => Promise.resolve([{ name: 'orders' }, { name: 'customers' }, { name: 'system.views' }]) }),
      collection,
      command: (command: Record<string, unknown>) => {
        if ('dbStats' in command) return Promise.resolve({ collections: 2, objects: 12_000, dataSize: 8192, storageSize: 16_384, indexes: 2, indexSize: 2048 });
        if (options.serverStatus === 'denied') return Promise.reject(unauthorized);
        return Promise.resolve({ version: '8.0.4', uptime: 3600, uptimeMillis: 3_600_400, localTime: new Date('2026-12-22T10:00:00.400Z'), connections: { current: 4, available: 800 }, opcounters: { insert: 1, query: 2, update: 3, delete: 4, getmore: 5, command: 6 } });
      },
    } as unknown as Parameters<typeof collectMongo>[0];
  }

  it('reads database, collection, index and server statistics', async () => {
    const snapshot = await collectMongo(fakeDb({ serverStatus: 'ok', indexStats: 'ok' }));
    expect(snapshot.database).toMatchObject({ status: 'available', value: { collections: 2, indexSizeBytes: 2048 } });
    expect(snapshot.collections).toMatchObject({ status: 'available', value: [{ name: 'customers', count: 2000 }, { name: 'orders', count: 10_000, indexSizes: { _id_: 1024 } }] });
    expect(snapshot.indexUsage).toMatchObject({ status: 'available', value: [{ collection: 'customers', ops: 12 }, { collection: 'orders' }] });
    expect(snapshot.server).toMatchObject({ status: 'available', value: { uptimeSeconds: 3600, startedAt: '2026-12-22T09:00:00.000Z', opcounters: { command: 6 } } });
    expect(toSample(snapshot).counters).toMatchObject({ query: 2 });
  });

  it('reports each part it may not read, and keeps the rest', async () => {
    const snapshot = await collectMongo(fakeDb({ serverStatus: 'denied', indexStats: 'denied' }));
    expect(snapshot.server).toMatchObject({ status: 'unavailable', reason: 'permission' });
    expect(snapshot.indexUsage).toMatchObject({ status: 'unavailable', reason: 'permission' });
    expect(snapshot.collections.status).toBe('available');
    expect(toSample(snapshot).counters).toBeNull();
    expect(unavailable(Object.assign(new Error('no such command'), { code: 59 })).reason).toBe('unsupported');
  });
});

describe('downsampling a long window', () => {
  it('merges rates by total change over total time, and recomputes the hit ratio', async () => {
    const { downsample } = await import('../../src/monitoring/rates.js');
    const point = (at: number, commits: number | null, hit: number, read: number) => ({
      at: new Date(at * 1000).toISOString(),
      intervalSeconds: 10,
      rates: { commitsPerSecond: commits, blocksHitPerSecond: hit, blocksReadPerSecond: read, hitRatio: hit / (hit + read) },
      gauges: { connections: at },
    });
    const merged = downsample([point(10, 1, 90, 10), point(20, 3, 0, 0), point(30, null, 10, 90), point(40, 5, 0, 0)], 2);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ intervalSeconds: 20, gauges: { connections: 20 } });
    expect(merged[0]?.rates.commitsPerSecond).toBe(2);
    expect(merged[0]?.rates.hitRatio).toBeCloseTo(0.9, 12);
    // The interval with no rate is left out of the average, not counted as zero.
    expect(merged[1]?.rates.commitsPerSecond).toBe(5);
    expect(merged[1]?.rates.hitRatio).toBeCloseTo(0.1, 12);
    expect(downsample(merged, 5)).toBe(merged);
  });
});

describe('sampling on request', () => {
  it('shares one collection between requests that arrive together', async () => {
    let resolve: (() => void) | undefined;
    const collect = vi.fn(
      () =>
        new Promise<PostgresSnapshot>((done) => {
          resolve = () => done(pgSnapshot(new Date().toISOString(), {}));
        }),
    );
    const service = new MonitoringService({ postgres: collect, mongodb: vi.fn() }, new MemoryMetadataStore(), { running: null });
    const reports = Promise.all([service.report('postgres'), service.report('postgres')]);
    await vi.waitFor(() => expect(resolve).toBeDefined());
    resolve?.();
    const [first, second] = await reports;
    expect(collect).toHaveBeenCalledTimes(1);
    expect(first.sampling.samples).toBe(1);
    expect(second.sampling.samples).toBe(1);
    service.close();
  });

  it('gives no rate between samples much closer than one interval', () => {
    const [point] = rateSeries(
      [stored(pgSnapshot('2026-12-22T10:00:00.000Z', { xactCommit: 1 })), stored(pgSnapshot('2026-12-22T10:00:00.400Z', { xactCommit: 3 }))],
      10_000,
    );
    expect(point?.rates.commitsPerSecond).toBeNull();
  });
});
