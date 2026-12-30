import type { Benchmark } from '../types/benchmark.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { HistoryEntry, HistoryFilter, SavedQuery } from '../types/history.js';
import type { PlanResult } from '../types/plan.js';
import { duplicateName, tagMatches, type MetadataStore, type StoredSample } from './metadata-store.js';

const MEMORY_BENCHMARKS = 200;

/** Used when no metadata user is configured, and in tests. Lost when the server stops. */
export class MemoryMetadataStore implements MetadataStore {
  readonly kind = 'memory';
  private history: HistoryEntry[] = [];
  private plans = new Map<string, PlanResult>();
  private benchmarks = new Map<string, Benchmark>();
  private saved: SavedQuery[] = [];
  private samples: StoredSample[] = [];
  private nextSavedId = 1;

  addHistory(entry: HistoryEntry, plan: PlanResult | null): Promise<void> {
    this.history.unshift(entry);
    if (plan) this.plans.set(entry.id, plan);
    return Promise.resolve();
  }

  listHistory({ engine, action, status, search, limit, offset }: HistoryFilter) {
    const needle = search?.toLowerCase();
    const matching = this.history.filter(
      (entry) =>
        (!engine || entry.engine === engine) &&
        (!action || entry.action === action) &&
        (!status || entry.status === status) &&
        (!needle || entry.query.toLowerCase().includes(needle)),
    );
    return Promise.resolve({ entries: matching.slice(offset, offset + limit), total: matching.length });
  }

  getHistory(id: string) {
    return Promise.resolve(this.history.find((entry) => entry.id === id) ?? null);
  }

  getPlan(id: string) {
    return Promise.resolve(this.plans.get(id) ?? null);
  }

  deleteHistory(id: string) {
    const before = this.history.length;
    this.history = this.history.filter((entry) => entry.id !== id);
    this.plans.delete(id);
    return Promise.resolve(this.history.length < before);
  }

  clearHistory(engine?: DatabaseEngine) {
    const removed = this.history.filter((entry) => !engine || entry.engine === engine);
    this.history = this.history.filter((entry) => engine && entry.engine !== engine);
    for (const { id } of removed) this.plans.delete(id);
    return Promise.resolve(removed.length);
  }

  pruneHistory(keep: number) {
    for (const { id } of this.history.slice(keep)) this.plans.delete(id);
    this.history = this.history.slice(0, keep);
    return Promise.resolve();
  }

  saveBenchmark(benchmark: Benchmark) {
    this.benchmarks.set(benchmark.id, structuredClone(benchmark));
    // Bounded, like everything kept in memory: the oldest go first.
    for (const id of this.benchmarks.keys()) {
      if (this.benchmarks.size <= MEMORY_BENCHMARKS) break;
      this.benchmarks.delete(id);
    }
    return Promise.resolve();
  }

  getBenchmark(id: string) {
    return Promise.resolve(this.benchmarks.get(id) ?? null);
  }

  listBenchmarks({ tag, limit }: { tag?: string; limit: number }) {
    const all = [...this.benchmarks.values()].filter((benchmark) => !tag || tagMatches(benchmark.config.tag, tag));
    all.sort((a, b) => b.environment.startedAt.localeCompare(a.environment.startedAt));
    return Promise.resolve(all.slice(0, limit));
  }

  deleteBenchmarks(tagPrefix: string) {
    let removed = 0;
    for (const [id, benchmark] of this.benchmarks) {
      if (tagMatches(benchmark.config.tag, tagPrefix)) {
        this.benchmarks.delete(id);
        removed += 1;
      }
    }
    for (const entry of this.history) if (entry.benchmarkId && !this.benchmarks.has(entry.benchmarkId)) entry.benchmarkId = null;
    return Promise.resolve(removed);
  }

  listSavedQueries(engine?: DatabaseEngine) {
    return Promise.resolve(this.saved.filter((query) => !engine || query.engine === engine).toSorted((a, b) => a.name.localeCompare(b.name)));
  }

  saveQuery(query: Omit<SavedQuery, 'id' | 'createdAt'>) {
    if (this.saved.some(({ name, engine }) => name === query.name && engine === query.engine)) return Promise.reject(duplicateName(query.name));
    const saved = { ...query, id: this.nextSavedId++, createdAt: new Date().toISOString() };
    this.saved.push(saved);
    return Promise.resolve(saved);
  }

  deleteSavedQuery(id: number) {
    const before = this.saved.length;
    this.saved = this.saved.filter((query) => query.id !== id);
    return Promise.resolve(this.saved.length < before);
  }

  addSample(sample: StoredSample) {
    this.samples.push(sample);
    return Promise.resolve();
  }

  listSamples(engine: DatabaseEngine, since: Date) {
    const from = since.toISOString();
    return Promise.resolve(this.samples.filter((sample) => sample.engine === engine && sample.at >= from));
  }

  pruneSamples(before: Date) {
    const limit = before.toISOString();
    this.samples = this.samples.filter(({ at }) => at >= limit);
    return Promise.resolve();
  }

  close() {
    return Promise.resolve();
  }
}
