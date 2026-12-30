import type { Benchmark } from '../types/benchmark.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { HistoryEntry, HistoryFilter, SavedQuery } from '../types/history.js';
import type { PlanResult } from '../types/plan.js';
import { AppError } from '../utils/app-error.js';

/** A monitoring sample as stored: counters and gauges of one moment. */
export interface StoredSample {
  engine: DatabaseEngine;
  at: string;
  sample: Record<string, unknown>;
}

/**
 * Where QLens keeps its own records: query history, plans, benchmarks, saved queries and
 * monitoring samples. PostgreSQL's qlens_meta schema when the metadata user is configured,
 * otherwise memory. Both behave the same, so the services and tests do not care which.
 */
export interface MetadataStore {
  readonly kind: 'postgres' | 'memory';

  addHistory(entry: HistoryEntry, plan: PlanResult | null): Promise<void>;
  listHistory(filter: HistoryFilter): Promise<{ entries: HistoryEntry[]; total: number }>;
  getHistory(id: string): Promise<HistoryEntry | null>;
  getPlan(id: string): Promise<PlanResult | null>;
  deleteHistory(id: string): Promise<boolean>;
  /** Deletes every entry, or every entry of one engine. Returns how many. */
  clearHistory(engine?: DatabaseEngine): Promise<number>;
  /** Keeps the newest `keep` entries. */
  pruneHistory(keep: number): Promise<void>;

  saveBenchmark(benchmark: Benchmark): Promise<void>;
  getBenchmark(id: string): Promise<Benchmark | null>;
  /** Newest first. A tag ending in ':' matches every tag that starts with it. */
  listBenchmarks(options: { tag?: string; limit: number }): Promise<Benchmark[]>;
  deleteBenchmarks(tagPrefix: string): Promise<number>;

  listSavedQueries(engine?: DatabaseEngine): Promise<SavedQuery[]>;
  saveQuery(query: Omit<SavedQuery, 'id' | 'createdAt'>): Promise<SavedQuery>;
  deleteSavedQuery(id: number): Promise<boolean>;

  addSample(sample: StoredSample): Promise<void>;
  /** Oldest first. */
  listSamples(engine: DatabaseEngine, since: Date): Promise<StoredSample[]>;
  pruneSamples(before: Date): Promise<void>;

  close(): Promise<void>;
}

export const duplicateName = (name: string) =>
  new AppError(409, 'SAVED_QUERY_EXISTS', `A saved query called "${name}" already exists for this database. Choose another name.`);

/** True if a stored tag matches the filter: exactly, or by prefix when the filter ends in ':'. */
export function tagMatches(tag: string | null | undefined, filter: string): boolean {
  if (!tag) return false;
  return filter.endsWith(':') ? tag.startsWith(filter) : tag === filter;
}

/**
 * Removes the database's raw explain output from a plan, everywhere it appears. A stored
 * benchmark needs the steps to compare plans, not the raw text, which can be large.
 */
export function withoutRaw<T extends { plan: PlanResult['plan'] | null }>(holder: T): T {
  if (!holder.plan) return holder;
  const plan = { ...holder.plan, raw: null, nodes: holder.plan.nodes.map((node) => ({ ...node, raw: {} })) } as PlanResult['plan'];
  return { ...holder, plan };
}

/** Plans larger than this are stored without their raw output. */
export const MAX_STORED_PLAN_BYTES = 1_000_000;

export function planForStorage(result: PlanResult): PlanResult {
  return JSON.stringify(result).length > MAX_STORED_PLAN_BYTES ? withoutRaw(result) : result;
}
