// The monitoring API contract. client/src/types/monitoring.ts mirrors this file.
//
// Every value is one of two kinds, and the names say which:
// - gauge: a measurement of this moment, such as connections open now or a size.
// - counter: cumulative since the statistics were last reset, such as commits. A counter alone
//   says little; rates come from the difference between two samples.
import type { DatabaseEngine } from './engine.js';

export type UnavailableReason = 'permission' | 'unsupported' | 'not-installed' | 'not-loaded' | 'error';

/** A part of the statistics that may be missing, with the reason when it is. */
export type Optional<T> = { status: 'available'; value: T } | { status: 'unavailable'; reason: UnavailableReason; detail: string };

export interface PostgresTableStats {
  schema: string;
  name: string;
  /** Gauges. Estimates kept by the statistics collector. */
  liveRows: number;
  deadRows: number;
  tableBytes: number;
  indexBytes: number;
  totalBytes: number;
  /** Counters, since the statistics were reset. */
  seqScan: number;
  seqTupRead: number;
  idxScan: number | null;
  idxTupFetch: number | null;
  heapBlksHit: number;
  heapBlksRead: number;
  lastAnalyze: string | null;
  lastAutoanalyze: string | null;
}

export interface PostgresIndexStats {
  schema: string;
  table: string;
  name: string;
  sizeBytes: number;
  unique: boolean;
  /** Counters. */
  idxScan: number;
  idxTupRead: number;
  idxTupFetch: number;
}

export interface PostgresStatement {
  queryId: string;
  query: string;
  /** Counters, since pg_stat_statements was reset. */
  calls: number;
  totalExecMs: number;
  meanExecMs: number;
  rows: number;
  sharedBlksHit: number;
  sharedBlksRead: number;
}

export interface PostgresCounters {
  xactCommit: number;
  xactRollback: number;
  blksRead: number;
  blksHit: number;
  tupReturned: number;
  tupFetched: number;
  tupInserted: number;
  tupUpdated: number;
  tupDeleted: number;
  tempFiles: number;
  tempBytes: number;
  deadlocks: number;
  /** Summed over the user tables. */
  seqScan: number;
  idxScan: number;
}

export interface PostgresSnapshot {
  engine: 'postgres';
  at: string;
  database: { name: string; version: string; sizeBytes: number; maxConnections: number; statsReset: string | null };
  /**
   * Gauges, for this database. Sessions of other roles show no state to the QLens user, so
   * they are counted as hidden.
   */
  connections: { total: number; active: number; idle: number; idleInTransaction: number; other: number; hidden: number };
  counters: PostgresCounters;
  tables: PostgresTableStats[];
  indexes: PostgresIndexStats[];
  statements: Optional<PostgresStatement[]>;
}

export interface MongoCollectionStats {
  name: string;
  /** Gauges. */
  count: number;
  sizeBytes: number;
  storageSizeBytes: number;
  totalIndexSizeBytes: number;
  avgObjSizeBytes: number | null;
  indexSizes: Record<string, number>;
}

export interface MongoIndexUsage {
  collection: string;
  name: string;
  /** Counter: operations that used the index since `since`. */
  ops: number;
  since: string | null;
}

export interface MongoOpcounters {
  insert: number;
  query: number;
  update: number;
  delete: number;
  getmore: number;
  command: number;
}

export interface MongoSnapshot {
  engine: 'mongodb';
  at: string;
  database: Optional<{
    name: string;
    collections: number;
    objects: number;
    dataSizeBytes: number;
    storageSizeBytes: number;
    indexes: number;
    indexSizeBytes: number;
  }>;
  collections: Optional<MongoCollectionStats[]>;
  indexUsage: Optional<MongoIndexUsage[]>;
  /** serverStatus. Needs the qlensMonitoring role that npm run db:seed grants. */
  server: Optional<{
    version: string;
    uptimeSeconds: number;
    /** When the server started, from its clock and uptime. Its counters start at zero then. */
    startedAt: string;
    connections: { current: number; available: number };
    /** Counters, since the server started. */
    opcounters: MongoOpcounters;
  }>;
}

export type Snapshot = PostgresSnapshot | MongoSnapshot;

/** One point of a rate chart: the change between two samples, divided by the time between them. */
export interface RatePoint {
  at: string;
  intervalSeconds: number;
  /** Null when the counters were reset in between, or a sample is missing. */
  rates: Record<string, number | null>;
  /** Gauges at the second sample. */
  gauges: Record<string, number | null>;
}

export interface MonitoringReport {
  engine: DatabaseEngine;
  /** unavailable: the last attempt to collect failed. Older samples are still in `series`. */
  status: 'ok' | 'unavailable';
  error: { code: string; message: string } | null;
  sampling: {
    intervalMs: number;
    retentionMs: number;
    /** active: sampling. paused: a benchmark is running, and sampling would disturb it. */
    state: 'active' | 'paused';
    storage: 'postgres' | 'memory';
    samples: number;
  };
  latest: Snapshot | null;
  series: RatePoint[];
}
