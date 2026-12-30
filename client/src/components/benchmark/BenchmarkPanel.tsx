import type { ReactNode } from 'react';
import type { ApiError } from '../../api/databases';
import { finished, isRunning, type ComparisonState, type EngineBenchmarks, type Settings, type Slot, type SlotState } from '../../hooks/useBenchmarks';
import type { Benchmark, Comparison, DatasetSize, Equivalence, Measurement, WorkDone } from '../../types/benchmark';
import type { DatabaseEngine } from '../../types/engine';
import { benchmarkReport, benchmarksToCsv, download, exportFileName, type LabelledBenchmark } from '../../utils/benchmark-export';
import {
  describeProgress,
  describeVerdict,
  formatDuration,
  formatPercentChange,
  formatPValue,
  formatSignedDuration,
  formatSpeedup,
  MEASUREMENT_NAMES,
  MEASUREMENT_TEXT,
} from '../../utils/benchmark-format';
import { ENGINE_NAMES, formatCount } from '../../utils/format';
import { QueryFailure } from '../workbench/ResultPanel';
import { RunsChart, RunsComparisonChart, SummaryComparisonChart } from './BenchmarkCharts';
import { Segmented } from '../ui/Segmented';

interface BenchmarkPanelProps {
  engine: DatabaseEngine;
  query: string;
  state: EngineBenchmarks;
  onSettingsChange: (settings: Settings) => void;
  onRun: (slot: Slot, settings: Settings) => void;
  onCancel: (slot: SlotState) => void;
  onReset: () => void;
  onShowIndexes: () => void;
}

const LIMITS = {
  warmupRuns: { min: 0, max: 20 },
  measuredRuns: { min: 5, max: 100 },
  timeoutMs: { min: 100, max: 30_000 },
} as const;

const DATASETS: DatasetSize[] = ['small', 'medium', 'large'];
const DATASET_ORDERS: Record<DatasetSize, number> = { small: 10_000, medium: 100_000, large: 500_000 };

export function BenchmarkPanel({ engine, query, state, onSettingsChange, onRun, onCancel, onReset, onShowIndexes }: BenchmarkPanelProps) {
  const { settings, before, after, comparison } = state;
  const baseline = finished(before);
  const busy = isRunning(before) || isRunning(after);
  // The after benchmark must repeat the baseline exactly, so its settings are fixed.
  const locked = baseline !== null;
  const active = locked ? baseline.config : settings;
  const set = (change: Partial<Settings>) => onSettingsChange({ ...settings, ...change });

  return (
    <div className="h-full overflow-auto">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-panel px-3 py-1.5">
        <Segmented
          label="What to measure"
          value={active.measurement}
          disabled={locked || busy}
          onChange={(measurement) => set({ measurement })}
          options={[
            { value: 'database', label: 'Database time' },
            { value: 'application', label: 'Application time' },
          ]}
        />
        <p className="min-w-0 flex-1 text-xs text-muted">{MEASUREMENT_TEXT[active.measurement]}</p>
      </div>

      <div className="mx-auto max-w-5xl space-y-6 px-4 py-4">
        <fieldset disabled={locked || busy} className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <legend className="sr-only">Benchmark settings</legend>
          <NumberSetting label="Warm-up runs" value={active.warmupRuns} {...LIMITS.warmupRuns} onChange={(warmupRuns) => set({ warmupRuns })} />
          <NumberSetting label="Measured runs" value={active.measuredRuns} {...LIMITS.measuredRuns} onChange={(measuredRuns) => set({ measuredRuns })} />
          <NumberSetting label="Limit per run, ms" value={active.timeoutMs} step={100} {...LIMITS.timeoutMs} onChange={(timeoutMs) => set({ timeoutMs })} />
          <label className="flex flex-col gap-1">
            Loaded dataset
            <select className="field" value={active.dataset} onChange={(event) => set({ dataset: event.target.value as DatasetSize })}>
              {DATASETS.map((size) => (
                <option key={size} value={size}>
                  {size}, {formatCount(DATASET_ORDERS[size])} orders
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        <p className="-mt-3 text-xs text-muted">
          {locked ? (
            <>
              Fixed by the baseline, so both benchmarks run the same way.{' '}
              <button type="button" className="link" onClick={onReset} disabled={busy}>
                Start over
              </button>
            </>
          ) : (
            'QLens checks the dataset but never loads one. Runs go one at a time, and nothing else can run in QLens meanwhile.'
          )}
        </p>

        <ol className="grid gap-4 md:grid-cols-2">
          <StepCard
            step="Before"
            title="Benchmark the original query"
            query={baseline?.config.query ?? query}
            slot={before}
            action={
              <button type="button" className="button-primary" disabled={busy} onClick={() => onRun('before', settings)}>
                {baseline ? 'Run the baseline again' : 'Run baseline'}
              </button>
            }
            onCancel={() => onCancel(before)}
            onUseDataset={locked ? undefined : (dataset) => set({ dataset })}
          />
          <StepCard
            step="After"
            title="Change one thing, then benchmark again"
            query={query}
            slot={after}
            hint={
              baseline && (
                <p className="text-sm text-muted">
                  {query.trim() === baseline.config.query.trim() ? (
                    <>
                      Same query.{' '}
                      <button type="button" className="link" onClick={onShowIndexes}>
                        Create an index in the Indexes tab
                      </button>
                      , then run this.
                    </>
                  ) : (
                    'The query in the editor is a rewrite. QLens will check that it returns the same rows.'
                  )}
                </p>
              )
            }
            action={
              <button type="button" className="button-primary" disabled={!baseline || busy} onClick={() => baseline && onRun('after', baseline.config)}>
                Run after
              </button>
            }
            onCancel={() => onCancel(after)}
          />
        </ol>

        <ComparisonSection state={comparison} before={baseline} after={finished(after)} engine={engine} />

        <Exports engine={engine} before={before} after={after} comparison={comparison.phase === 'done' ? comparison.comparison : null} />
      </div>
    </div>
  );
}

function NumberSetting(props: { label: string; value: number; min: number; max: number; step?: number; onChange: (value: number) => void }) {
  const { label, value, min, max, step = 1, onChange } = props;
  return (
    <label className="flex flex-col gap-1">
      {label}
      <input
        type="number"
        className="field tabular-nums"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, Math.round(next))));
        }}
      />
      <span className="text-xs text-muted">
        {formatCount(min)} to {formatCount(max)}
      </span>
    </label>
  );
}

interface StepCardProps {
  step: 'Before' | 'After';
  title: string;
  query: string;
  slot: SlotState;
  hint?: ReactNode;
  action: ReactNode;
  onCancel: () => void;
  onUseDataset?: (dataset: DatasetSize) => void;
}

function StepCard({ step, title, query, slot, hint, action, onCancel, onUseDataset }: StepCardProps) {
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded border border-line bg-panel p-4">
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className={`size-2.5 rounded-sm ${step === 'Before' ? 'bg-series-1' : 'bg-series-2'}`}
        />
        <h3 className="font-semibold">
          {step}: {title}
        </h3>
      </div>
      <pre className="max-h-24 overflow-auto rounded border border-line bg-page px-2.5 py-2 font-mono text-xs whitespace-pre-wrap">{query || 'The editor is empty.'}</pre>
      {hint}
      <SlotStatus slot={slot} onCancel={onCancel} onUseDataset={onUseDataset} />
      <div>{action}</div>
    </li>
  );
}

function SlotStatus({ slot, onCancel, onUseDataset }: { slot: SlotState; onCancel: () => void; onUseDataset?: (dataset: DatasetSize) => void }) {
  if (slot.phase === 'idle') return null;
  if (slot.phase === 'starting') return <p role="status" className="text-sm text-muted">Starting</p>;
  if (slot.phase === 'refused') return <InlineFailure error={slot.error} />;

  const { benchmark } = slot;
  if (benchmark.status === 'running') {
    const { completed, total } = benchmark.progress;
    return (
      <div role="status" className="space-y-1.5 text-sm">
        <div className="flex items-center justify-between gap-2">
          <span>{describeProgress(benchmark)}</span>
          <button type="button" className="link" onClick={onCancel}>
            Cancel
          </button>
        </div>
        <progress className="h-2 w-full accent-[var(--color-brand)]" value={completed} max={total} />
      </div>
    );
  }
  if (benchmark.status === 'failed') {
    const found = benchmark.environment.dataset;
    const fixable = benchmark.error?.code === 'DATASET_MISMATCH' && found && found.size !== 'custom' && onUseDataset;
    return (
      <div className="space-y-1 text-sm">
        <p role="alert" className="font-semibold text-down">{benchmark.error?.message}</p>
        {fixable && (
          <button type="button" className="link" onClick={() => onUseDataset(found.size as DatasetSize)}>
            Set the dataset to {found.size}, which is loaded
          </button>
        )}
      </div>
    );
  }
  if (benchmark.status === 'cancelled') {
    const measured = benchmark.runs.filter(({ phase }) => phase === 'measured').length;
    return <p className="text-sm text-muted">Cancelled after {measured} measured runs. Statistics need a complete benchmark.</p>;
  }
  const { statistics } = benchmark;
  return statistics ? (
    <p className="text-sm">
      Median <strong className="font-semibold">{formatDuration(statistics.medianMs, benchmark.resolutionMs)}</strong> over {statistics.count}{' '}
      runs, 95th percentile {formatDuration(statistics.p95Ms, benchmark.resolutionMs)}.
    </p>
  ) : null;
}

function InlineFailure({ error }: { error: ApiError }) {
  return (
    <p role="alert" className="text-sm font-semibold text-down">
      {error.message}
    </p>
  );
}

function ComparisonSection({ state, before, after, engine }: { state: ComparisonState; before: Benchmark | null; after: Benchmark | null; engine: DatabaseEngine }) {
  if (state.phase === 'failed') return <QueryFailure error={state.error} />;
  if (state.phase === 'comparing') return <p role="status" className="text-muted">Comparing</p>;
  if (state.phase === 'done' && before && after) return <ComparisonView comparison={state.comparison} before={before} after={after} engine={engine} />;
  // Until there is a comparison, the baseline's own result is shown.
  return before ? <BenchmarkResult benchmark={before} engine={engine} /> : null;
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-lg font-semibold">{value}</dd>
      {detail && <dd className="text-xs text-muted">{detail}</dd>}
    </div>
  );
}

function BenchmarkResult({ benchmark, engine }: { benchmark: Benchmark; engine: DatabaseEngine }) {
  const { statistics, resolutionMs } = benchmark;
  if (!statistics) return null;
  const format = (ms: number) => formatDuration(ms, resolutionMs);
  return (
    <section aria-labelledby="baseline-title" className="space-y-4 border-t border-line pt-4">
      <h3 id="baseline-title" className="font-semibold">
        Baseline: {MEASUREMENT_NAMES[benchmark.config.measurement].toLowerCase()}
      </h3>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Metric label="Median" value={format(statistics.medianMs)} detail={`${statistics.count} measured runs`} />
        <Metric label="95th percentile" value={format(statistics.p95Ms)} />
        <Metric label="Mean" value={format(statistics.meanMs)} detail={statistics.standardDeviationMs === null ? undefined : `standard deviation ${format(statistics.standardDeviationMs)}`} />
        <Metric label="Minimum to maximum" value={`${format(statistics.minMs).replace(' ms', '')} to ${format(statistics.maxMs)}`} detail={variation(statistics.coefficientOfVariation)} />
      </dl>
      <RunsChart benchmark={benchmark} />
      <WorkTable before={benchmark.work} after={undefined} engine={engine} />
      <Record benchmarks={[['Baseline', benchmark]]} />
    </section>
  );
}

function variation(cv: number | null): string | undefined {
  if (cv === null) return undefined;
  const percent = cv * 100;
  return `runs vary by ${percent.toFixed(percent < 10 ? 1 : 0)}% (coefficient of variation)`;
}

const EQUIVALENCE_NAMES: Record<Equivalence['status'], string> = {
  identical: 'Same rows, same order',
  'same-rows-different-order': 'Same rows, different order',
  different: 'Different results',
  unverified: 'Not verified',
};

function ComparisonView({ comparison, before, after, engine }: { comparison: Comparison; before: Benchmark; after: Benchmark; engine: DatabaseEngine }) {
  const resolution = Math.max(before.resolutionMs, after.resolutionMs);
  const { significance, equivalence } = comparison;
  const invalid = equivalence.status === 'different';

  return (
    <section aria-labelledby="comparison-title" className="space-y-5 border-t border-line pt-4">
      <div>
        <h3 id="comparison-title" className="text-xs text-muted">
          {MEASUREMENT_NAMES[comparison.measurement]}, median of {before.statistics?.count} runs each
        </h3>
        <p className={`mt-1 text-xl font-semibold ${invalid ? 'text-down' : ''}`}>
          {invalid ? 'The results differ, so the timing does not show an optimization.' : describeVerdict(comparison)}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        <Metric label="Median before" value={formatDuration(comparison.medianBeforeMs, resolution)} />
        <Metric label="Median after" value={formatDuration(comparison.medianAfterMs, resolution)} />
        <Metric label="Difference" value={formatSignedDuration(comparison.differenceMs, resolution)} detail="after minus before" />
        <Metric label="Change" value={formatPercentChange(comparison.percentChange)} detail="negative is faster" />
        <Metric label="Speedup" value={formatSpeedup(comparison.speedup)} detail="before divided by after" />
        <Metric label="Significance" value={formatPValue(significance.pValue)} detail={`Mann-Whitney U ${significance.u}, two-sided`} />
      </dl>

      {comparison.notes.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm text-warn">
          {comparison.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <SummaryComparisonChart before={before} after={after} />
        <RunsComparisonChart before={before} after={after} />
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <section aria-labelledby="result-title">
          <h4 id="result-title" className="mb-1 font-semibold">
            Result
          </h4>
          <p className={invalid ? 'font-semibold text-down' : equivalence.status === 'unverified' ? 'text-warn' : ''}>
            {EQUIVALENCE_NAMES[equivalence.status]}
            {comparison.queryChanged ? ' (rewritten query)' : ''}
          </p>
          <p className="text-sm text-muted">{equivalence.detail}</p>
        </section>

        <section aria-labelledby="indexes-title">
          <h4 id="indexes-title" className="mb-1 font-semibold">
            Index changes
          </h4>
          {comparison.indexes.added.length + comparison.indexes.removed.length === 0 ? (
            <p className="text-sm text-muted">None on the tables or collections the query reads.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {comparison.indexes.added.map(({ name, definition }) => (
                <li key={`+${name}`}>
                  Added <code className="font-mono break-all">{name}</code>
                  <span className="block font-mono text-xs break-all text-muted">{definition}</span>
                </li>
              ))}
              {comparison.indexes.removed.map(({ name }) => (
                <li key={`-${name}`}>
                  Removed <code className="font-mono break-all">{name}</code>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="plan-title">
          <h4 id="plan-title" className="mb-1 font-semibold">
            Plan steps
          </h4>
          {comparison.plan.removed.length + comparison.plan.added.length === 0 ? (
            <p className="text-sm text-muted">The plan did not change.</p>
          ) : (
            <ul className="space-y-0.5 font-mono text-xs">
              {comparison.plan.removed.map((step, index) => (
                <li key={`-${index}`} className="break-all">
                  <span className="text-down">− </span>
                  {step}
                </li>
              ))}
              {comparison.plan.added.map((step, index) => (
                <li key={`+${index}`} className="break-all">
                  <span className="text-up">+ </span>
                  {step}
                </li>
              ))}
              {comparison.plan.unchanged.length > 0 && (
                <li className="font-sans text-muted">{comparison.plan.unchanged.length} unchanged: {comparison.plan.unchanged.join(', ')}</li>
              )}
            </ul>
          )}
        </section>

        <section aria-labelledby="work-title">
          <h4 id="work-title" className="mb-1 font-semibold">
            Work done, from the profiling run
          </h4>
          <WorkTable before={comparison.work.before} after={comparison.work.after} engine={engine} />
        </section>
      </div>

      <Record benchmarks={[['Before', before], ['After', after]]} />
      <p className="text-xs text-muted">
        Every run reads a warm cache: this is not a cold-cache test. The numbers hold for this computer, this dataset and this
        moment. docs/BENCHMARKING.md explains the method and its limits.
      </p>
    </section>
  );
}

const WORK_ROWS: { key: keyof WorkDone; postgres: string; mongodb: string }[] = [
  { key: 'rowsRead', postgres: 'Rows read by scans', mongodb: '' },
  { key: 'docsExamined', postgres: '', mongodb: 'Documents examined' },
  { key: 'keysExamined', postgres: '', mongodb: 'Index keys examined' },
  { key: 'sharedHit', postgres: 'Buffer hits (8 kB pages in memory)', mongodb: '' },
  { key: 'sharedRead', postgres: 'Buffer reads (pages from disk or OS cache)', mongodb: '' },
];

function WorkTable({ before, after, engine }: { before: WorkDone | null; after: WorkDone | null | undefined; engine: DatabaseEngine }) {
  const rows = WORK_ROWS.filter(({ key }) => (before?.[key] ?? null) !== null || (after?.[key] ?? null) !== null);
  if (rows.length === 0) return <p className="text-sm text-muted">{ENGINE_NAMES[engine]} reported no counts.</p>;
  const cell = (value: number | null | undefined) => (value === null || value === undefined ? '' : formatCount(value));
  return (
    <table className="w-full text-left text-sm tabular-nums">
      <thead className="text-xs text-muted">
        <tr>
          <th className="py-1 font-normal">Measure</th>
          <th className="py-1 text-right font-normal">{after === undefined ? 'Baseline' : 'Before'}</th>
          {after !== undefined && <th className="py-1 text-right font-normal">After</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ key, postgres, mongodb }) => (
          <tr key={key} className="border-t border-line">
            <td className="py-1">{engine === 'postgres' ? postgres : mongodb}</td>
            <td className="py-1 text-right">{cell(before?.[key])}</td>
            {after !== undefined && <td className="py-1 text-right">{cell(after?.[key])}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What the result depends on, recorded with it: query, database, dataset, indexes, settings and times. */
function Record({ benchmarks }: { benchmarks: [string, Benchmark][] }) {
  const measurement = (value: Measurement) => MEASUREMENT_NAMES[value];
  const rows: [string, (benchmark: Benchmark) => ReactNode][] = [
    ['Query', ({ config }) => <code className="font-mono text-xs break-all whitespace-pre-wrap">{config.query}</code>],
    ['Database', ({ config, environment }) => `${ENGINE_NAMES[config.engine]} ${environment.databaseVersion ?? ''}`],
    ['Dataset', ({ environment }) => (environment.dataset ? `${environment.dataset.size}, ${formatCount(environment.dataset.orders)} orders` : '')],
    ['Indexes', ({ environment }) => environment.indexes.map(({ name }) => name).join(', ') || 'None'],
    ['Measured', ({ config, resolutionMs }) => `${measurement(config.measurement)}, resolution ${resolutionMs} ms`],
    ['Runs', ({ config }) => `${config.warmupRuns} warm-up, ${config.measuredRuns} measured, ${formatCount(config.timeoutMs)} ms limit each`],
    ['Started', ({ environment }) => new Date(environment.startedAt).toLocaleString()],
    ['Finished', ({ environment }) => (environment.finishedAt ? new Date(environment.finishedAt).toLocaleString() : '')],
  ];
  return (
    <details className="text-sm">
      <summary className="link inline-block">Recorded settings and environment</summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left align-top">
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-1 pr-3 font-normal" />
              {benchmarks.map(([label]) => (
                <th key={label} className="py-1 pr-3 font-normal">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, value]) => (
              <tr key={label} className="border-t border-line align-top">
                <th scope="row" className="py-1 pr-3 font-normal text-muted">
                  {label}
                </th>
                {benchmarks.map(([name, benchmark]) => (
                  <td key={name} className="py-1 pr-3">
                    {value(benchmark)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Exports({ engine, before, after, comparison }: { engine: DatabaseEngine; before: SlotState; after: SlotState; comparison: Comparison | null }) {
  const entries: LabelledBenchmark[] = [];
  for (const [label, slot] of [['before', before], ['after', after]] as const) {
    if (slot.phase === 'tracking' && slot.benchmark.status !== 'running' && slot.benchmark.runs.length > 0) entries.push({ label, benchmark: slot.benchmark });
  }
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4 text-sm">
      <span className="text-muted">Download the measurements</span>
      <button type="button" className="button" onClick={() => download(exportFileName(engine, 'csv'), benchmarksToCsv(entries), 'text/csv;charset=utf-8')}>
        CSV, one row per run
      </button>
      <button
        type="button"
        className="button"
        onClick={() => download(exportFileName(engine, 'json'), JSON.stringify(benchmarkReport(entries, comparison), null, 2), 'application/json')}
      >
        JSON, everything recorded
      </button>
    </div>
  );
}
