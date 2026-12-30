import type { MetadataStore, StoredSample } from '../metadata/metadata-store.js';
import { downsample, rateSeries, toSample } from '../monitoring/rates.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { MonitoringReport, Snapshot } from '../types/monitoring.js';
import { AppError } from '../utils/app-error.js';
import type { ExclusiveActivity } from '../utils/exclusive-activity.js';
import { logger } from '../utils/logger.js';

export interface MonitoringOptions {
  /** Time between samples. */
  intervalMs: number;
  /** Samples older than this are deleted. */
  retentionMs: number;
  /** Sampling stops when nobody has asked for this long, and starts again on the next request. */
  idleStopMs: number;
  /** Samples kept in memory, as a fallback when the store cannot be read. */
  memorySamples: number;
}

export const MONITORING_DEFAULTS: MonitoringOptions = {
  intervalMs: 10_000,
  retentionMs: 24 * 60 * 60 * 1000,
  idleStopMs: 5 * 60 * 1000,
  memorySamples: 360,
};

export const WINDOWS = { '15m': 15 * 60_000, '1h': 60 * 60_000, '6h': 6 * 60 * 60_000, '24h': 24 * 60 * 60_000 } as const;
export type MonitoringWindow = keyof typeof WINDOWS;

type Collectors = Record<DatabaseEngine, () => Promise<Snapshot>>;

interface EngineState {
  timer: NodeJS.Timeout | undefined;
  lastRequest: number;
  latest: Snapshot | null;
  error: { code: string; message: string } | null;
  memory: StoredSample[];
  paused: boolean;
  ticks: number;
  /** The sample being collected, so requests that arrive together share one. */
  inflight: Promise<void> | null;
}

/**
 * Samples each database's statistics every few seconds while someone is watching, keeps the
 * samples (in qlens_meta when configured) and turns successive samples into rates. It pauses
 * while a benchmark runs, because its own queries would add to the measured load.
 */
export class MonitoringService {
  private readonly state: Record<DatabaseEngine, EngineState>;

  constructor(
    private readonly collectors: Collectors,
    private readonly store: MetadataStore,
    private readonly activity: Pick<ExclusiveActivity, 'running'>,
    private readonly options: MonitoringOptions = MONITORING_DEFAULTS,
    private readonly now: () => number = Date.now,
  ) {
    const fresh = (): EngineState => ({ timer: undefined, lastRequest: 0, latest: null, error: null, memory: [], paused: false, ticks: 0, inflight: null });
    this.state = { postgres: fresh(), mongodb: fresh() };
  }

  async report(engine: DatabaseEngine, window: MonitoringWindow = '1h'): Promise<MonitoringReport> {
    const state = this.state[engine];
    state.lastRequest = this.now();
    // The first request collects at once, so the page never waits a whole interval.
    if (!state.latest || this.now() - Date.parse(state.latest.at) > this.options.intervalMs * 2) await this.sample(engine);
    this.start(engine);

    const since = new Date(this.now() - WINDOWS[window]);
    let samples: StoredSample[];
    try {
      samples = await this.store.listSamples(engine, since);
    } catch {
      samples = state.memory.filter(({ at }) => at >= since.toISOString());
    }
    return {
      engine,
      status: state.error ? 'unavailable' : 'ok',
      error: state.error,
      sampling: {
        intervalMs: this.options.intervalMs,
        retentionMs: this.options.retentionMs,
        state: state.paused ? 'paused' : 'active',
        storage: this.store.kind,
        samples: samples.length,
      },
      latest: state.latest,
      series: downsample(rateSeries(samples, this.options.intervalMs)),
    };
  }

  /** Collects one sample, unless a benchmark is running or one is already being collected. Never throws. */
  sample(engine: DatabaseEngine): Promise<void> {
    const state = this.state[engine];
    state.inflight ??= this.collect(engine).finally(() => {
      state.inflight = null;
    });
    return state.inflight;
  }

  private async collect(engine: DatabaseEngine): Promise<void> {
    const state = this.state[engine];
    state.paused = this.activity.running === 'a benchmark';
    if (state.paused) return;
    let snapshot: Snapshot;
    try {
      snapshot = await this.collectors[engine]();
    } catch (error) {
      state.error = error instanceof AppError ? { code: error.code, message: error.message } : { code: 'MONITORING_FAILED', message: (error as Error).message };
      return;
    }
    state.error = null;
    state.latest = snapshot;
    const stored: StoredSample = { engine, at: snapshot.at, sample: toSample(snapshot) as unknown as Record<string, unknown> };
    state.memory.push(stored);
    if (state.memory.length > this.options.memorySamples) state.memory.shift();
    state.ticks += 1;
    try {
      await this.store.addSample(stored);
      if (state.ticks % 30 === 0) await this.store.pruneSamples(new Date(this.now() - this.options.retentionMs));
    } catch (error) {
      logger.warn('Monitoring sample not stored', { engine, reason: (error as Error).message });
    }
  }

  private start(engine: DatabaseEngine): void {
    const state = this.state[engine];
    if (state.timer) return;
    state.timer = setInterval(() => {
      if (this.now() - state.lastRequest > this.options.idleStopMs) {
        this.stop(engine);
        return;
      }
      void this.sample(engine);
    }, this.options.intervalMs);
    // Sampling alone never keeps the process running.
    state.timer.unref();
  }

  stop(engine: DatabaseEngine): void {
    const state = this.state[engine];
    clearInterval(state.timer);
    state.timer = undefined;
  }

  close(): void {
    this.stop('postgres');
    this.stop('mongodb');
  }
}
