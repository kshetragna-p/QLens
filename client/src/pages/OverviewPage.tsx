import { RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import { listBenchmarks } from '../api/benchmarks';
import { fetchIndexOverview, fetchSchema } from '../api/databases';
import { navigate } from '../app/sections';
import { InlineError, Metric, StatusDot } from '../components/ui/States';
import { useHistory } from '../hooks/useHistory';
import { databaseStatus, useHealth } from '../state/health';
import { useWorkspace } from '../state/workspace';
import type { IndexChange } from '../types/advisor';
import type { Benchmark } from '../types/benchmark';
import type { DatabaseEngine } from '../types/engine';
import type { HistoryEntry } from '../types/history';
import type { DatabaseSchema } from '../types/schema';
import { formatDuration, MEASUREMENT_NAMES } from '../utils/benchmark-format';
import { ENGINE_NAMES, formatBytes, formatCount, formatLatency, formatTime } from '../utils/format';
import { describeAction } from './HistoryPage';

const ENGINES: DatabaseEngine[] = ['postgres', 'mongodb'];
const SERIES: Record<DatabaseEngine, string> = { postgres: 'var(--color-series-1)', mongodb: 'var(--color-series-2)' };

/** Loads something that depends on the server, again whenever `key` changes. */
function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, key: string): { value: T | null; error: string | null } {
  const [state, setState] = useState<{ key: string; value: T | null; error: string | null }>({ key: '', value: null, error: null });
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(
      (value) => setState({ key, value, error: null }),
      (error: unknown) => !controller.signal.aborted && setState({ key, value: null, error: error instanceof Error ? error.message : String(error) }),
    );
    return () => controller.abort();
    // `load` is recreated on every render; `key` says when it needs to run again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? state : { value: null, error: null };
}

function Card({ title, action, children, className = '' }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={`flex min-w-0 flex-col rounded border border-line bg-panel ${className}`}>
      <div className="flex h-9 items-center gap-2 border-b border-line px-3">
        <h2 className="flex-1 font-medium">{title}</h2>
        {action}
      </div>
      <div className="min-h-0 flex-1 p-3">{children}</div>
    </section>
  );
}

export default function OverviewPage() {
  const workspace = useWorkspace();
  const { health, checkNow } = useHealth();
  const status = { postgres: databaseStatus(health, 'postgres'), mongodb: databaseStatus(health, 'mongodb') };
  const { state: history, reload } = useHistory(workspace.activity, { limit: 60 });

  return (
    <div className="h-full overflow-auto">
      <div className="grid gap-3 p-3 xl:grid-cols-12">
        <Card
          title="Connections"
          className="xl:col-span-5"
          action={
            <button type="button" className="icon-button" aria-label="Check the connections now" title="Check the connections now" onClick={checkNow}>
              <RefreshCw size={14} />
            </button>
          }
        >
          <Connections />
        </Card>
        <Card title="Recent activity" className="xl:col-span-7" action={<button type="button" className="link text-xs" onClick={() => navigate('history')}>Open Query History</button>}>
          {history.phase === 'failed' ? (
            <InlineError>
              {history.message}{' '}
              <button type="button" className="link" onClick={reload}>
                Try again
              </button>
            </InlineError>
          ) : (
            <Activity entries={history.phase === 'ready' ? history.page.entries : null} total={history.phase === 'ready' ? history.page.total : 0} />
          )}
        </Card>
        <Card title="Demo dataset" className="xl:col-span-5" action={<button type="button" className="link text-xs" onClick={() => navigate('schema')}>Open Schema Explorer</button>}>
          <Dataset status={status} />
        </Card>
        <Card title="Recent index changes" className="xl:col-span-4">
          <IndexChanges status={status} version={workspace.activity} />
        </Card>
        <Card title="Recent benchmarks" className="xl:col-span-3" action={<button type="button" className="link text-xs" onClick={() => navigate('benchmarks')}>Open</button>}>
          <Benchmarks version={workspace.activity} />
        </Card>
      </div>
    </div>
  );
}

function Connections() {
  const { health } = useHealth();
  if (health.phase === 'checking') return <p className="text-muted">Checking</p>;
  if (health.phase === 'unreachable') return <InlineError>The QLens server is not responding. Start it with npm run dev.</InlineError>;
  const { report } = health;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {ENGINES.map((engine) => {
        const database = report.databases[engine];
        return (
          <div key={engine} className="rounded border border-line p-3">
            <p className="mb-2 flex items-center gap-2 font-medium">
              <StatusDot status={database.status} />
              {ENGINE_NAMES[engine]}
              <span className={`ml-auto text-xs ${database.status === 'up' ? 'text-up' : 'text-down'}`}>{database.status === 'up' ? 'Connected' : 'Not connected'}</span>
            </p>
            {database.status === 'up' ? (
              <dl className="grid grid-cols-2 gap-2">
                <Metric label="Version" value={database.version} />
                <Metric label="Health check" value={formatLatency(database.latencyMs)} detail="round trip" />
                <Metric label="Database" value={database.database} />
                <Metric label="Pool" value={`${database.pool.inUse} / ${database.pool.max}`} detail={`${database.pool.open} open, in use / max`} />
              </dl>
            ) : (
              <div className="space-y-1">
                <p className="text-muted">{database.error.message}</p>
                <p className="font-mono text-xs text-faint">{database.error.code}</p>
              </div>
            )}
          </div>
        );
      })}
      <p className="text-xs text-faint sm:col-span-2">
        Server up {Math.floor(report.uptimeSeconds / 60)} min. Checked {formatTime(report.checkedAt)}, every 5 seconds.
      </p>
    </div>
  );
}

const median = (values: number[]) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
};

interface ActivityPoint {
  index: number;
  engine: DatabaseEngine;
  durationMs: number;
  entry: HistoryEntry;
}

function Activity({ entries, total }: { entries: HistoryEntry[] | null; total: number }) {
  if (!entries) return <p className="text-muted">Reading the history</p>;
  if (entries.length === 0) {
    return (
      <p className="text-muted">
        The history is empty. Queries run, explained, analyzed or benchmarked in the{' '}
        <button type="button" className="link" onClick={() => navigate('workspace')}>
          workspace
        </button>{' '}
        are counted here.
      </p>
    );
  }
  // Only QLens's round trips go in one chart: a benchmark median is database time, another kind.
  const timed = entries.filter(
    (entry): entry is HistoryEntry & { durationMs: number } => entry.durationMeasurement === 'application' && entry.durationMs !== null && entry.durationMs > 0,
  );
  const failed = entries.filter(({ status }) => status === 'failed').length;
  const runs = timed.filter(({ action, status }) => action === 'run' && status === 'succeeded');
  const points: ActivityPoint[] = timed
    .slice()
    .reverse()
    .map((entry, index) => ({ index: index + 1, engine: entry.engine, durationMs: entry.durationMs, entry }));
  const enginesShown = ENGINES.filter((engine) => points.some((point) => point.engine === engine));
  // A log axis from the power of ten below the fastest request to the one above the slowest,
  // so every bar, however short, starts at the bottom of the plot.
  const durations = points.map(({ durationMs }) => durationMs);
  const domain = durations.length === 0 ? [1, 10] : [10 ** Math.floor(Math.log10(Math.min(...durations))), 10 ** Math.ceil(Math.log10(Math.max(...durations) * 1.0001))];

  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Metric label="In the history" value={formatCount(total)} detail="kept by the server" />
        <Metric label="Failed" value={formatCount(failed)} detail={`of the last ${entries.length}`} />
        <Metric label="Median run" value={runs.length ? formatLatency(median(runs.map(({ durationMs }) => durationMs)) ?? 0) : '\u2014'} detail={`round trip of ${runs.length} ${runs.length === 1 ? 'run' : 'runs'}`} />
        <Metric label="Slowest round trip" value={timed.length ? formatLatency(Math.max(...timed.map(({ durationMs }) => durationMs))) : '\u2014'} detail={`of the last ${entries.length}`} />
      </dl>
      {points.length > 0 && (
      <figure>
        <figcaption className="mb-1 flex flex-wrap items-baseline gap-x-4 text-xs">
          <span className="font-medium text-ink">Round trip of the last {points.length} requests, oldest first, ms, log scale</span>
          {enginesShown.length > 1 &&
            enginesShown.map((engine) => (
              <span key={engine} className="flex items-center gap-1.5 text-muted">
                <span aria-hidden="true" className="size-2.5 rounded-sm" style={{ background: SERIES[engine] }} />
                {ENGINE_NAMES[engine]}
              </span>
            ))}
        </figcaption>
        <div className="h-40" role="img" aria-label="Bar chart of request round trips. Query History lists every value.">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={points} margin={{ top: 6, right: 4, bottom: 0, left: 0 }} barCategoryGap={1}>
              <CartesianGrid vertical={false} stroke="var(--color-grid)" />
              <XAxis dataKey="index" tick={false} axisLine={{ stroke: 'var(--color-line-strong)' }} tickLine={false} height={4} />
              <YAxis
                scale="log"
                domain={domain}
                ticks={ticksBetween(domain)}
                tick={{ fill: 'var(--color-muted)', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                width={44}
                tickFormatter={(value: number) => Number(value.toPrecision(2)).toLocaleString('en-US')}
              />
              <Tooltip
                cursor={{ fill: 'var(--color-raised)' }}
                content={({ active, payload }: TooltipContentProps) => {
                  const point = payload[0]?.payload as ActivityPoint | undefined;
                  if (!active || !point) return null;
                  return (
                    <div className="max-w-72 rounded border border-line-strong bg-raised px-2.5 py-1.5 text-xs shadow-lg">
                      <p className="font-mono font-semibold">{formatLatency(point.durationMs)}</p>
                      <p className="text-muted">
                        {describeAction(point.entry)} on {ENGINE_NAMES[point.engine]}, {point.entry.status}, {formatTime(point.entry.at)}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-faint">{point.entry.query.replace(/\s+/g, ' ')}</p>
                    </div>
                  );
                }}
              />
              <Bar dataKey="durationMs" maxBarSize={14} radius={[2, 2, 0, 0]} isAnimationActive={false}>
                {points.map((point) => (
                  <Cell key={point.index} fill={SERIES[point.engine]} fillOpacity={point.entry.status === 'failed' ? 0.45 : 1} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="mt-1 text-xs text-faint">Lighter bars failed. Every value, with its query, is in Query History.</p>
      </figure>
      )}
    </div>
  );
}

/** One tick per power of ten. */
function ticksBetween([low, high]: number[]): number[] {
  const ticks: number[] = [];
  for (let value = low ?? 1; value <= (high ?? 1) * 1.0001; value *= 10) ticks.push(Number(value.toPrecision(1)));
  return ticks;
}

function Dataset({ status }: { status: Record<DatabaseEngine, 'up' | 'down' | 'unknown'> }) {
  // A database known to be down is not asked: the health check already says why.
  const load = (engine: DatabaseEngine) => (signal: AbortSignal) =>
    status[engine] === 'down' ? Promise.reject(new Error('Not connected.')) : fetchSchema(engine, 'estimated', signal);
  const postgres = useLoad<DatabaseSchema>(load('postgres'), `postgres-${status.postgres}`);
  const mongodb = useLoad<DatabaseSchema>(load('mongodb'), `mongodb-${status.mongodb}`);

  const rows = (schema: DatabaseSchema | null) =>
    !schema
      ? []
      : schema.engine === 'postgres'
        ? schema.tables.map((table) => ({ name: table.reference, count: table.rowCount.exact ?? table.rowCount.estimated, bytes: table.totalBytes }))
        : schema.collections.map((collection) => ({ name: collection.name, count: collection.documentCount.exact ?? collection.documentCount.estimated, bytes: collection.totalBytes }));

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {ENGINES.map((engine) => {
        const loaded = engine === 'postgres' ? postgres : mongodb;
        const items = rows(loaded.value);
        return (
          <div key={engine} className="min-w-0">
            <p className="eyebrow mb-1">{ENGINE_NAMES[engine]}, estimated counts</p>
            {loaded.error ? (
              <p className="text-muted">{status[engine] === 'down' ? 'Not connected.' : loaded.error}</p>
            ) : !loaded.value ? (
              <p className="text-muted">Reading</p>
            ) : items.length === 0 ? (
              <p className="text-muted">Empty. Run npm run db:seed.</p>
            ) : (
              <table className="w-full text-xs">
                <tbody>
                  {items.map((item) => (
                    <tr key={item.name} className="border-b border-line last:border-b-0">
                      <td className="truncate py-1 font-mono">{item.name}</td>
                      <td className="py-1 text-right font-mono tabular-nums">{item.count === null ? '\u2014' : formatCount(item.count)}</td>
                      <td className="py-1 pl-3 text-right text-faint tabular-nums">{formatBytes(item.bytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </div>
  );
}

function IndexChanges({ status, version }: { status: Record<DatabaseEngine, 'up' | 'down' | 'unknown'>; version: number }) {
  const load = (engine: DatabaseEngine) => (signal: AbortSignal) =>
    status[engine] === 'down' ? Promise.reject(new Error('Not connected.')) : fetchIndexOverview(engine, signal);
  const postgres = useLoad(load('postgres'), `postgres-${status.postgres}-${version}`);
  const mongodb = useLoad(load('mongodb'), `mongodb-${status.mongodb}-${version}`);
  const changes: (IndexChange & { engine: DatabaseEngine })[] = [
    ...(postgres.value?.changes ?? []).map((change) => ({ ...change, engine: 'postgres' as const })),
    ...(mongodb.value?.changes ?? []).map((change) => ({ ...change, engine: 'mongodb' as const })),
  ]
    .sort((a, b) => b.changedAt.localeCompare(a.changedAt))
    .slice(0, 8);
  const unavailable = ENGINES.filter((engine) => (engine === 'postgres' ? postgres : mongodb).error);

  return (
    <div className="space-y-2">
      {changes.length === 0 ? (
        <p className="text-muted">No index has been created or dropped through QLens.</p>
      ) : (
        <ul className="space-y-1.5">
          {changes.map((change) => (
            <li key={`${change.engine}-${change.id}`} className="flex items-baseline gap-2">
              <StatusDot status={change.succeeded ? 'up' : 'down'} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-xs">{change.indexName}</span>
                <span className="block text-xs text-faint">
                  {change.action === 'create' ? 'Created' : 'Dropped'} on {ENGINE_NAMES[change.engine]} {change.target}
                  {change.succeeded ? '' : ', failed'}, {new Date(change.changedAt).toLocaleString()}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {unavailable.length > 0 && <p className="text-xs text-faint">{unavailable.map((engine) => ENGINE_NAMES[engine]).join(' and ')}: change log not available while not connected.</p>}
      <button type="button" className="link text-xs" onClick={() => navigate('advisor')}>
        Open Index Advisor
      </button>
    </div>
  );
}

function Benchmarks({ version }: { version: number }) {
  const { value, error } = useLoad<Benchmark[]>((signal) => listBenchmarks({ limit: 5 }, signal), `benchmarks-${version}`);
  if (error) return <InlineError>{error}</InlineError>;
  if (!value) return <p className="text-muted">Reading</p>;
  if (value.length === 0) return <p className="text-muted">None yet. Run one in Benchmarks or the Demo Lab.</p>;
  return (
    <ul className="space-y-2">
      {value.slice(0, 6).map((benchmark) => (
        <li key={benchmark.id} className="min-w-0">
          <p className="flex items-baseline gap-2">
            <StatusDot status={benchmark.status === 'done' ? 'up' : benchmark.status === 'running' ? 'warn' : 'down'} />
            <span className="font-mono text-xs">
              {benchmark.statistics ? `median ${formatDuration(benchmark.statistics.medianMs, benchmark.resolutionMs)}` : benchmark.status}
            </span>
            <span className="ml-auto text-xs text-faint">{ENGINE_NAMES[benchmark.config.engine]}</span>
          </p>
          <p className="truncate pl-4 font-mono text-xs text-muted" title={benchmark.config.query}>
            {benchmark.config.query.replace(/\s+/g, ' ')}
          </p>
          <p className="pl-4 text-xs text-faint">
            {MEASUREMENT_NAMES[benchmark.config.measurement]}, {benchmark.config.measuredRuns} runs, {formatTime(benchmark.environment.startedAt)}
          </p>
        </li>
      ))}
    </ul>
  );
}
