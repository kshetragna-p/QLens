import { useCallback, useEffect, useRef, useState } from 'react';
import { cancelBenchmark, compareBenchmarks, fetchBenchmark, startBenchmark } from '../api/benchmarks';
import { ApiError } from '../api/databases';
import type { Benchmark, BenchmarkConfig, Comparison } from '../types/benchmark';
import type { DatabaseEngine } from '../types/engine';

export type Settings = Omit<BenchmarkConfig, 'engine' | 'query'>;

/** A benchmark slot: nothing yet, starting, running or finished (done, failed or cancelled). */
export type SlotState =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | { phase: 'tracking'; benchmark: Benchmark }
  | { phase: 'refused'; error: ApiError };

export type ComparisonState =
  | { phase: 'idle' }
  | { phase: 'comparing' }
  | { phase: 'done'; comparison: Comparison }
  | { phase: 'failed'; error: ApiError };

export type Slot = 'before' | 'after';

export interface EngineBenchmarks {
  settings: Settings;
  before: SlotState;
  after: SlotState;
  comparison: ComparisonState;
}

const POLL_MS = 400;

export const DEFAULT_SETTINGS: Settings = {
  measurement: 'database',
  warmupRuns: 3,
  measuredRuns: 20,
  timeoutMs: 10_000,
  dataset: 'small',
};

const initial = (settings: Settings = DEFAULT_SETTINGS): EngineBenchmarks => ({
  settings,
  before: { phase: 'idle' },
  after: { phase: 'idle' },
  comparison: { phase: 'idle' },
});

const toApiError = (error: unknown) => (error instanceof ApiError ? error : new ApiError('UNKNOWN', String(error)));
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const isRunning = (slot: SlotState) =>
  slot.phase === 'starting' || (slot.phase === 'tracking' && slot.benchmark.status === 'running');

export const finished = (slot: SlotState) =>
  slot.phase === 'tracking' && slot.benchmark.status === 'done' ? slot.benchmark : null;

/**
 * The before-and-after workflow, kept per engine so switching tabs or engines keeps it.
 * The after benchmark always reuses the before one's settings, so the two stay comparable.
 */
export function useBenchmarks(defaults: Omit<Settings, 'dataset'> = DEFAULT_SETTINGS) {
  const [state, setState] = useState<Record<DatabaseEngine, EngineBenchmarks>>(() => ({
    postgres: initial({ ...defaults, dataset: 'small' }),
    mongodb: initial({ ...defaults, dataset: 'small' }),
  }));

  // New defaults from Settings apply where no baseline fixes the settings yet. The dataset stays.
  const { measurement, warmupRuns, measuredRuns, timeoutMs } = defaults;
  useEffect(() => {
    setState((current) => {
      const next = { ...current };
      for (const engine of ['postgres', 'mongodb'] as const) {
        if (finished(current[engine].before)) continue;
        next[engine] = { ...current[engine], settings: { ...current[engine].settings, measurement, warmupRuns, measuredRuns, timeoutMs } };
      }
      return next;
    });
  }, [measurement, warmupRuns, measuredRuns, timeoutMs]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const update = useCallback((engine: DatabaseEngine, change: (current: EngineBenchmarks) => EngineBenchmarks) => {
    if (alive.current) setState((current) => ({ ...current, [engine]: change(current[engine]) }));
  }, []);

  const setSettings = useCallback(
    (engine: DatabaseEngine, settings: Settings) => update(engine, (current) => ({ ...current, settings })),
    [update],
  );

  const compare = useCallback(
    async (engine: DatabaseEngine, before: Benchmark, after: Benchmark) => {
      update(engine, (current) => ({ ...current, comparison: { phase: 'comparing' } }));
      try {
        const comparison = await compareBenchmarks(before.id, after.id);
        update(engine, (current) => ({ ...current, comparison: { phase: 'done', comparison } }));
      } catch (error) {
        update(engine, (current) => ({ ...current, comparison: { phase: 'failed', error: toApiError(error) } }));
      }
    },
    [update],
  );

  const run = useCallback(
    async (engine: DatabaseEngine, slot: Slot, query: string, settings: Settings, before: Benchmark | null) => {
      const setSlot = (next: SlotState) => update(engine, (current) => ({ ...current, [slot]: next }));
      // A new baseline makes the old after benchmark and comparison meaningless.
      update(engine, (current) => ({
        ...current,
        ...(slot === 'before' ? { after: { phase: 'idle' } } : {}),
        comparison: { phase: 'idle' },
        [slot]: { phase: 'starting' },
      }));

      let benchmark: Benchmark;
      try {
        const { measurement, warmupRuns, measuredRuns, timeoutMs, dataset } = settings;
        // Only the settings: a baseline's config passed as settings must not bring its query.
        benchmark = await startBenchmark({ engine, query, measurement, warmupRuns, measuredRuns, timeoutMs, dataset });
      } catch (error) {
        setSlot({ phase: 'refused', error: toApiError(error) });
        return;
      }
      setSlot({ phase: 'tracking', benchmark });

      while (benchmark.status === 'running' && alive.current) {
        await delay(POLL_MS);
        try {
          benchmark = await fetchBenchmark(benchmark.id);
        } catch (error) {
          setSlot({ phase: 'refused', error: toApiError(error) });
          return;
        }
        setSlot({ phase: 'tracking', benchmark });
      }

      if (slot === 'after' && before && benchmark.status === 'done') await compare(engine, before, benchmark);
    },
    [update, compare],
  );

  const cancel = useCallback(async (slot: SlotState) => {
    if (slot.phase !== 'tracking') return;
    try {
      await cancelBenchmark(slot.benchmark.id);
    } catch {
      // It finished in the meantime. The next poll shows how it ended.
    }
  }, []);

  const reset = useCallback(
    (engine: DatabaseEngine) => update(engine, (current) => ({ ...initial(), settings: current.settings })),
    [update],
  );

  return { state, setSettings, run, cancel, reset };
}
