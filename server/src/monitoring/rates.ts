import type { StoredSample } from '../metadata/metadata-store.js';
import type { RatePoint, Snapshot } from '../types/monitoring.js';

/** What a sample keeps: counters for rates and a few gauges for charts. Never the per-table detail. */
export interface SampleData {
  /** Counters are compared only within one reset period. */
  resetMarker: string | null;
  counters: Record<string, number> | null;
  gauges: Record<string, number | null>;
}

export function toSample(snapshot: Snapshot): SampleData {
  if (snapshot.engine === 'postgres') {
    const { counters, connections, database } = snapshot;
    return {
      resetMarker: database.statsReset,
      counters: { ...counters },
      gauges: { connections: connections.total, activeConnections: connections.active, sizeBytes: database.sizeBytes },
    };
  }
  const server = snapshot.server.status === 'available' ? snapshot.server.value : null;
  const database = snapshot.database.status === 'available' ? snapshot.database.value : null;
  return {
    // When the server started, to 10 seconds. A restart resets the counters and moves it.
    resetMarker: server ? String(Math.round(Date.parse(server.startedAt) / 10_000)) : null,
    counters: server ? { ...server.opcounters } : null,
    gauges: { connections: server?.connections.current ?? null, dataSizeBytes: database?.dataSizeBytes ?? null },
  };
}

/** The rates each engine reports, from its counters. Ratios are computed separately. */
const RATE_NAMES: Record<string, [string, string][]> = {
  postgres: [
    ['commitsPerSecond', 'xactCommit'],
    ['rollbacksPerSecond', 'xactRollback'],
    ['blocksReadPerSecond', 'blksRead'],
    ['blocksHitPerSecond', 'blksHit'],
    ['tuplesReturnedPerSecond', 'tupReturned'],
    ['seqScansPerSecond', 'seqScan'],
    ['indexScansPerSecond', 'idxScan'],
    ['tempBytesPerSecond', 'tempBytes'],
  ],
  mongodb: [
    ['queriesPerSecond', 'query'],
    ['insertsPerSecond', 'insert'],
    ['updatesPerSecond', 'update'],
    ['deletesPerSecond', 'delete'],
    ['getmoresPerSecond', 'getmore'],
    ['commandsPerSecond', 'command'],
  ],
};

/**
 * Rates between successive samples: (later - earlier) / seconds between them. No rate is
 * given across a reset (the reset marker changed, or a counter went down), across a gap
 * longer than three sampling intervals, or between samples less than half an interval apart.
 */
export function rateSeries(samples: StoredSample[], intervalMs: number): RatePoint[] {
  const points: RatePoint[] = [];
  for (let index = 1; index < samples.length; index += 1) {
    const earlier = samples[index - 1] as StoredSample;
    const later = samples[index] as StoredSample;
    const a = earlier.sample as unknown as SampleData;
    const b = later.sample as unknown as SampleData;
    const seconds = (Date.parse(later.at) - Date.parse(earlier.at)) / 1000;
    const names = RATE_NAMES[later.engine] ?? [];
    const comparable =
      // Samples much closer than one interval, such as one taken on request just after a timed one,
      // give rates dominated by noise; samples further apart than three intervals are not successive.
      seconds * 1000 >= intervalMs / 2 &&
      seconds * 1000 <= intervalMs * 3 &&
      a.counters !== null &&
      b.counters !== null &&
      a.resetMarker === b.resetMarker &&
      Object.keys(b.counters).every((key) => (b.counters?.[key] ?? 0) >= (a.counters?.[key] ?? 0));
    const delta = (key: string) => (comparable ? (b.counters?.[key] ?? 0) - (a.counters?.[key] ?? 0) : null);

    const rates: Record<string, number | null> = {};
    for (const [rate, counter] of names) {
      const change = delta(counter);
      rates[rate] = change === null ? null : change / seconds;
    }
    if (later.engine === 'postgres') {
      const hit = delta('blksHit');
      const read = delta('blksRead');
      // The share of block requests served from shared buffers in this interval. None when idle.
      rates.hitRatio = hit === null || read === null || hit + read === 0 ? null : hit / (hit + read);
    }
    points.push({ at: later.at, intervalSeconds: seconds, rates, gauges: b.gauges });
  }
  return points;
}

/** The most points a report returns. A 24-hour window at 10 s holds 8,640. */
export const MAX_POINTS = 360;

/**
 * Merges successive points into at most `max`. A merged rate is the total change over the total
 * time, which is the average of the rates weighted by their intervals; intervals with no rate are
 * left out. Gauges keep the last value, since a gauge describes its moment.
 */
export function downsample(points: RatePoint[], max = MAX_POINTS): RatePoint[] {
  if (points.length <= max) return points;
  const size = Math.ceil(points.length / max);
  const merged: RatePoint[] = [];
  for (let start = 0; start < points.length; start += size) {
    const group = points.slice(start, start + size);
    const last = group[group.length - 1] as RatePoint;
    const rates: Record<string, number | null> = {};
    for (const name of Object.keys(last.rates)) {
      let weighted = 0;
      let seconds = 0;
      for (const point of group) {
        const rate = point.rates[name];
        if (rate === null || rate === undefined) continue;
        weighted += rate * point.intervalSeconds;
        seconds += point.intervalSeconds;
      }
      rates[name] = seconds > 0 ? weighted / seconds : null;
    }
    if ('hitRatio' in rates) {
      // A ratio is not averaged: it is recomputed from the merged block rates.
      const hit = rates.blocksHitPerSecond ?? null;
      const read = rates.blocksReadPerSecond ?? null;
      rates.hitRatio = hit === null || read === null || hit + read === 0 ? null : hit / (hit + read);
    }
    merged.push({ at: last.at, intervalSeconds: group.reduce((sum, { intervalSeconds }) => sum + intervalSeconds, 0), rates, gauges: last.gauges });
  }
  return merged;
}
