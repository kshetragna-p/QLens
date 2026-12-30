import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Measurement } from '../types/benchmark';
import type { PlanMode } from '../types/plan';

/** Preferences kept in this browser. Every one of them changes what a page does. */
export interface Settings {
  /** Rows or documents the workspace asks for. */
  maxRows: 100 | 500 | 1000;
  /** Time limit for each query the workspace runs, in milliseconds. */
  queryTimeoutMs: number;
  /** The plan the Explain button asks for. Analyze always measures. */
  explainMode: PlanMode;
  editorFontSize: number;
  editorWordWrap: boolean;
  benchmark: { measurement: Measurement; warmupRuns: number; measuredRuns: number; timeoutMs: number };
}

export const DEFAULT_SETTINGS: Settings = {
  maxRows: 100,
  queryTimeoutMs: 10_000,
  explainMode: 'estimated',
  editorFontSize: 13,
  editorWordWrap: false,
  benchmark: { measurement: 'database', warmupRuns: 3, measuredRuns: 20, timeoutMs: 10_000 },
};

const STORAGE_KEY = 'qlens.settings.v1';

/** Reads saved settings, keeping only values of the right type, so an old or edited entry cannot break the page. */
export function readSettings(stored: string | null): Settings {
  let saved: Partial<Settings>;
  try {
    saved = stored ? (JSON.parse(stored) as Partial<Settings>) : {};
  } catch {
    return DEFAULT_SETTINGS;
  }
  const pick = <T,>(value: unknown, fallback: T, valid: (candidate: unknown) => boolean): T => (valid(value) ? (value as T) : fallback);
  const between = (min: number, max: number) => (value: unknown) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
  const bench = (saved.benchmark ?? {}) as Partial<Settings['benchmark']>;
  return {
    maxRows: pick(saved.maxRows, DEFAULT_SETTINGS.maxRows, (value) => value === 100 || value === 500 || value === 1000),
    queryTimeoutMs: pick(saved.queryTimeoutMs, DEFAULT_SETTINGS.queryTimeoutMs, between(1000, 30_000)),
    explainMode: pick(saved.explainMode, DEFAULT_SETTINGS.explainMode, (value) => value === 'estimated' || value === 'actual'),
    editorFontSize: pick(saved.editorFontSize, DEFAULT_SETTINGS.editorFontSize, between(11, 18)),
    editorWordWrap: pick(saved.editorWordWrap, DEFAULT_SETTINGS.editorWordWrap, (value) => typeof value === 'boolean'),
    benchmark: {
      measurement: pick(bench.measurement, DEFAULT_SETTINGS.benchmark.measurement, (value) => value === 'database' || value === 'application'),
      warmupRuns: pick(bench.warmupRuns, DEFAULT_SETTINGS.benchmark.warmupRuns, between(0, 20)),
      measuredRuns: pick(bench.measuredRuns, DEFAULT_SETTINGS.benchmark.measuredRuns, between(5, 100)),
      timeoutMs: pick(bench.timeoutMs, DEFAULT_SETTINGS.benchmark.timeoutMs, between(100, 30_000)),
    },
  };
}

function load(): Settings {
  try {
    return readSettings(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage can be blocked. The defaults still work.
    return DEFAULT_SETTINGS;
  }
}

interface SettingsContextValue {
  settings: Settings;
  update: (change: Partial<Settings>) => void;
  reset: () => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(load);

  const save = useCallback((next: Settings) => {
    setSettings(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Kept for this visit only.
    }
  }, []);

  const value = useMemo<SettingsContextValue>(
    () => ({ settings, update: (change) => save({ ...settings, ...change }), reset: () => save(DEFAULT_SETTINGS) }),
    [settings, save],
  );
  return <SettingsContext value={value}>{children}</SettingsContext>;
}

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings must be used inside SettingsProvider');
  return value;
}
