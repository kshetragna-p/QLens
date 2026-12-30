import type { Benchmark, BenchmarkConfig, BenchmarkLimits, Comparison, DatasetSize } from '../types/benchmark';
import type { DatabaseEngine } from '../types/engine';
import { post, send } from './databases';

export type BenchmarkRequest = Omit<BenchmarkConfig, 'measurement' | 'warmupRuns' | 'measuredRuns' | 'timeoutMs'> &
  Partial<BenchmarkConfig>;

/** Starts a benchmark in the background. Poll it with fetchBenchmark until it is no longer running. */
export function startBenchmark(request: BenchmarkRequest): Promise<Benchmark> {
  return post<Benchmark>('/api/benchmarks', request);
}

export function fetchBenchmark(id: string, signal?: AbortSignal): Promise<Benchmark> {
  return send<Benchmark>(`/api/benchmarks/${id}`, signal ? { signal } : {});
}

/** Stops after the run in progress. The runs so far are kept, without statistics. */
export function cancelBenchmark(id: string): Promise<Benchmark> {
  return post<Benchmark>(`/api/benchmarks/${id}/cancel`, {});
}

export function compareBenchmarks(beforeId: string, afterId: string): Promise<Comparison> {
  return post<Comparison>('/api/benchmarks/compare', { beforeId, afterId });
}

export function fetchBenchmarkLimits(signal?: AbortSignal): Promise<BenchmarkLimits> {
  return send<BenchmarkLimits>('/api/benchmarks/limits', signal ? { signal } : {});
}

/** The benchmarks the server keeps, newest first. A tag ending in ':' matches every tag it begins. */
export function listBenchmarks(options: { tag?: string; limit?: number } = {}, signal?: AbortSignal): Promise<Benchmark[]> {
  const params = new URLSearchParams();
  if (options.tag) params.set('tag', options.tag);
  if (options.limit) params.set('limit', String(options.limit));
  const query = params.size > 0 ? `?${params.toString()}` : '';
  return send<Benchmark[]>(`/api/benchmarks${query}`, signal ? { signal } : {});
}

/** Deletes the stored benchmarks with this tag, or tag prefix. Returns how many. */
export async function deleteBenchmarks(tag: string): Promise<number> {
  const { deleted } = await send<{ deleted: number }>(`/api/benchmarks?tag=${encodeURIComponent(tag)}`, { method: 'DELETE' });
  return deleted;
}

/** The dataset loaded now, from the number of orders. */
export function fetchDataset(engine: DatabaseEngine, signal?: AbortSignal): Promise<{ size: DatasetSize | 'custom'; orders: number }> {
  return send(`/api/benchmarks/dataset/${engine}`, signal ? { signal } : {});
}
