import { useCallback, useEffect, useRef, useState } from 'react';
import { compareBenchmarks, deleteBenchmarks, fetchBenchmark, fetchDataset, listBenchmarks, startBenchmark } from '../api/benchmarks';
import { fetchIndexOverview } from '../api/databases';
import type { IndexOverview } from '../types/advisor';
import type { Benchmark, Comparison, DatasetSize } from '../types/benchmark';
import { isAfter, LAB_RUNS, labIndexName, labTag, latest, type LabExperiment } from '../utils/lab';

export type Dataset = { size: DatasetSize | 'custom'; orders: number };

export interface ExperimentState {
  phase: 'loading' | 'ready' | 'failed';
  message: string | null;
  dataset: Dataset | null;
  /** Every stored benchmark of this experiment, all sizes, newest first. */
  benchmarks: Benchmark[];
  overview: IndexOverview | null;
  indexName: string;
  indexExists: boolean;
  before: Benchmark | null;
  after: Benchmark | null;
  comparison: Comparison | null;
  /** A request in progress that is not a benchmark: comparing or resetting. */
  busy: 'comparing' | 'resetting' | null;
}

const POLL_MS = 500;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The state of one experiment, read from the server: the dataset loaded now, the benchmarks
 * tagged for this experiment and size, and whether its index exists. Nothing is kept only in the
 * browser, so a reload, another tab or a restart of the page finds the same state.
 */
export function useExperiment(experiment: LabExperiment) {
  const indexName = labIndexName(experiment.engine, experiment.optimization.target, experiment.optimization.columns);
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [benchmarks, setBenchmarks] = useState<Benchmark[]>([]);
  const [overview, setOverview] = useState<IndexOverview | null>(null);
  const [phase, setPhase] = useState<ExperimentState['phase']>('loading');
  const [message, setMessage] = useState<string | null>(null);
  // Kept with the pair it compares, so a stale comparison is never shown for a new pair.
  const [compared, setCompared] = useState<{ pair: string; comparison: Comparison } | null>(null);
  // The experiment the loaded state belongs to. Until it matches, the state is still loading.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [busy, setBusy] = useState<ExperimentState['busy']>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [found, stored, indexes] = await Promise.all([
        fetchDataset(experiment.engine),
        listBenchmarks({ tag: `lab:${experiment.id}:`, limit: 50 }),
        fetchIndexOverview(experiment.engine),
      ]);
      if (!alive.current) return;
      setDataset(found);
      setBenchmarks(stored);
      setOverview(indexes);
      setPhase('ready');
      setLoadedFor(experiment.id);
      setMessage(null);
    } catch (error) {
      if (!alive.current) return;
      setPhase('failed');
      setLoadedFor(experiment.id);
      setMessage(messageOf(error));
    }
  }, [experiment.engine, experiment.id]);

  useEffect(() => {
    // Through a promise, so no state is set during the effect itself.
    void Promise.resolve().then(refresh);
  }, [refresh]);

  const size = dataset && dataset.size !== 'custom' ? dataset.size : null;
  const before = size ? latest(benchmarks, labTag(experiment.id, size, 'before')) : null;
  const candidate = size ? latest(benchmarks, labTag(experiment.id, size, 'after')) : null;
  const after = isAfter(before, candidate) ? candidate : null;
  const indexExists = overview?.indexes.some(({ name, target }) => name === indexName && target === experiment.optimization.target) ?? false;

  // Follows a benchmark that is still running, including one started before the page opened.
  const running = [before, after].find((benchmark) => benchmark?.status === 'running');
  useEffect(() => {
    if (!running) return;
    let stop = false;
    const follow = async () => {
      while (!stop) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        try {
          const next = await fetchBenchmark(running.id);
          if (stop || !alive.current) return;
          setBenchmarks((current) => current.map((benchmark) => (benchmark.id === next.id ? next : benchmark)));
          if (next.status !== 'running') return;
        } catch (error) {
          if (!stop && alive.current) setMessage(messageOf(error));
          return;
        }
      }
    };
    void follow();
    return () => {
      stop = true;
    };
  }, [running?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Compares once both sides are done.
  const pair = before?.status === 'done' && after?.status === 'done' ? `${before.id}:${after.id}` : null;
  const comparison = compared && compared.pair === pair ? compared.comparison : null;
  useEffect(() => {
    if (!pair) return;
    const [beforeId, afterId] = pair.split(':') as [string, string];
    let current = true;
    compareBenchmarks(beforeId, afterId).then(
      (result) => current && setCompared({ pair, comparison: result }),
      (error: unknown) => current && setMessage(messageOf(error)),
    );
    return () => {
      current = false;
    };
  }, [pair]);

  const measure = useCallback(
    async (slot: 'before' | 'after') => {
      if (!size) return;
      setMessage(null);
      try {
        const started = await startBenchmark({
          engine: experiment.engine,
          query: experiment.query,
          measurement: experiment.measurement,
          dataset: size,
          tag: labTag(experiment.id, size, slot),
          ...LAB_RUNS,
        });
        if (alive.current) setBenchmarks((current) => [started, ...current]);
      } catch (error) {
        if (alive.current) setMessage(messageOf(error));
      }
    },
    [experiment, size],
  );

  /** Deletes this size's stored results. The index is dropped separately, with its own confirmation. */
  const clearResults = useCallback(
    async (scope: 'size' | 'all' = 'size') => {
      setBusy('resetting');
      try {
        await deleteBenchmarks(scope === 'all' || !size ? `lab:${experiment.id}:` : labTag(experiment.id, size));
        setCompared(null);
        await refresh();
      } catch (error) {
        setMessage(messageOf(error));
      } finally {
        setBusy(null);
      }
    },
    [experiment.id, size, refresh],
  );

  const loading = loadedFor !== experiment.id;
  const state: ExperimentState = {
    phase: loading ? 'loading' : phase,
    message: loading ? null : message,
    dataset: loading ? null : dataset,
    benchmarks: loading ? [] : benchmarks,
    overview: loading ? null : overview,
    indexName,
    indexExists: !loading && indexExists,
    before: loading ? null : before,
    after: loading ? null : after,
    comparison: loading ? null : comparison,
    busy: busy ?? (pair && !comparison ? 'comparing' : null),
  };
  return { state, refresh, measure, clearResults };
}
