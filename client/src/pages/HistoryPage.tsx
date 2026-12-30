import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleExclamationPoint,
  CircleSlash,
  Gauge,
  RefreshCw,
  RotateCcwClock,
  SquareTerminal,
  Trash,
  Waypoints,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchBenchmark } from '../api/benchmarks';
import { clearHistory, deleteHistoryEntry, deleteSavedQuery, fetchHistoryPlan, fetchSavedQueries } from '../api/history';
import { navigate } from '../app/sections';
import { SaveQueryDialog } from '../components/history/SaveQueryDialog';
import { CopyButton } from '../components/ui/CopyButton';
import { EmptyState, InlineError, Loading, Metric, PanelHeader } from '../components/ui/States';
import { Tabs } from '../components/ui/Tabs';
import { useHistory } from '../hooks/useHistory';
import { useWorkspace } from '../state/workspace';
import type { Benchmark } from '../types/benchmark';
import type { DatabaseEngine } from '../types/engine';
import type { HistoryAction, HistoryEntry, HistoryPage as Page, HistoryStatus, SavedQuery } from '../types/history';
import { ENGINE_NAMES, formatCount, formatLatency } from '../utils/format';

export const ACTION_NAMES: Record<HistoryAction, string> = {
  run: 'Run',
  explain: 'Explain',
  advise: 'Analyze',
  benchmark: 'Benchmark',
};

export function describeAction(entry: Pick<HistoryEntry, 'action' | 'mode'>): string {
  if (entry.action === 'run' || entry.action === 'benchmark') return ACTION_NAMES[entry.action];
  return `${ACTION_NAMES[entry.action]}, ${entry.mode === 'actual' ? 'measured' : 'estimated'}`;
}

const PAGE_SIZE = 50;
const MEASURED_BY = {
  application: 'QLens round trip',
  database: 'database time',
} as const;

type Filter<T> = 'all' | T;

/** Time with seconds, and the date when it is not today. */
function when(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

function duration(entry: HistoryEntry): string {
  return entry.durationMs === null ? '\u2014' : formatLatency(entry.durationMs);
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function HistoryPage() {
  const [tab, setTab] = useState<'history' | 'saved'>('history');
  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]">
      <div className="border-b border-line bg-panel px-3">
        <Tabs
          label="History views"
          idPrefix="history"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'history', label: 'History' },
            { id: 'saved', label: 'Saved queries' },
          ]}
        />
      </div>
      <div id="history-panel" role="tabpanel" aria-labelledby={`history-tab-${tab}`} className="grid min-h-0">
        {tab === 'history' ? <HistoryList /> : <SavedQueries />}
      </div>
    </div>
  );
}

function HistoryList() {
  const workspace = useWorkspace();
  const [engine, setEngine] = useState<Filter<DatabaseEngine>>('all');
  const [action, setAction] = useState<Filter<HistoryAction>>('all');
  const [status, setStatus] = useState<Filter<HistoryStatus>>('all');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // The search goes to the server a moment after typing stops, not on every key.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const query = {
    ...(engine !== 'all' && { engine }),
    ...(action !== 'all' && { action }),
    ...(status !== 'all' && { status }),
    ...(search && { search }),
    limit: PAGE_SIZE,
    offset,
  };
  const { state, reload } = useHistory(workspace.activity, query);
  const filter =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setOffset(0);
    };

  if (state.phase === 'loading') return <Loading>Reading the history</Loading>;
  if (state.phase === 'failed') {
    return (
      <div className="space-y-3 p-4">
        <InlineError>{state.message}</InlineError>
        <button type="button" className="button" onClick={reload}>
          Try again
        </button>
      </div>
    );
  }

  const { page } = state;
  const filtered = engine !== 'all' || action !== 'all' || status !== 'all' || search !== '';
  const selected = page.entries.find(({ id }) => id === selectedId) ?? page.entries[0] ?? null;

  async function clear() {
    try {
      await clearHistory(engine === 'all' ? undefined : engine);
      setConfirming(false);
      setProblem(null);
      setOffset(0);
      reload();
    } catch (error) {
      setProblem(messageOf(error));
    }
  }

  async function remove(entry: HistoryEntry) {
    try {
      await deleteHistoryEntry(entry.id);
      setProblem(null);
      // On a page that just lost its last entry, go back one page.
      if (page.entries.length === 1 && offset > 0) setOffset(Math.max(0, offset - PAGE_SIZE));
      reload();
    } catch (error) {
      setProblem(messageOf(error));
    }
  }

  return (
    <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)]">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <input
          type="search"
          className="field w-60"
          placeholder="Search query text"
          aria-label="Search query text"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <select className="field" aria-label="Database" value={engine} onChange={(event) => filter(setEngine)(event.target.value as Filter<DatabaseEngine>)}>
          <option value="all">Both databases</option>
          <option value="postgres">PostgreSQL</option>
          <option value="mongodb">MongoDB</option>
        </select>
        <select className="field" aria-label="Action" value={action} onChange={(event) => filter(setAction)(event.target.value as Filter<HistoryAction>)}>
          <option value="all">Every action</option>
          <option value="run">Run</option>
          <option value="explain">Explain</option>
          <option value="advise">Analyze</option>
          <option value="benchmark">Benchmark</option>
        </select>
        <select className="field" aria-label="Outcome" value={status} onChange={(event) => filter(setStatus)(event.target.value as Filter<HistoryStatus>)}>
          <option value="all">Any outcome</option>
          <option value="succeeded">Succeeded</option>
          <option value="failed">Failed</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <StorageNote page={page} />
        <span className="ml-auto flex items-center gap-2">
          <button type="button" className="button" onClick={reload}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </button>
          {confirming ? (
            <>
              <span className="text-xs text-warn">
                Delete {engine === 'all' ? 'the whole history' : `every ${ENGINE_NAMES[engine]} entry`}, including stored plans?
              </span>
              <button type="button" className="button" onClick={() => void clear()}>
                Delete
              </button>
              <button type="button" className="button" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="button" disabled={page.total === 0 && !filtered} onClick={() => setConfirming(true)}>
              <Trash size={14} aria-hidden="true" />
              {engine === 'all' ? 'Clear history' : `Clear ${ENGINE_NAMES[engine]} history`}
            </button>
          )}
        </span>
        {problem && <InlineError>{problem}</InlineError>}
      </div>

      {page.total === 0 && !filtered ? (
        <EmptyState icon={<RotateCcwClock size={22} />} title="Nothing yet">
          Queries run, explained, analyzed or benchmarked appear here, with what was measured. Result rows are never stored, only their count.
        </EmptyState>
      ) : (
        <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_25rem] max-lg:grid-cols-1">
          <div className="flex min-h-0 flex-col">
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full table-fixed">
                <caption className="sr-only">Query history, newest first</caption>
                <thead className="sticky top-0 z-10 bg-panel text-xs text-muted">
                  <tr>
                    <th scope="col" className="w-28 px-3 py-1.5 text-left font-normal">
                      Time
                    </th>
                    <th scope="col" className="w-24 px-3 py-1.5 text-left font-normal">
                      Database
                    </th>
                    <th scope="col" className="w-40 px-3 py-1.5 text-left font-normal">
                      Action
                    </th>
                    <th scope="col" className="px-3 py-1.5 text-left font-normal">
                      Query
                    </th>
                    <th scope="col" className="w-28 px-3 py-1.5 text-right font-normal">
                      Duration
                    </th>
                    <th scope="col" className="w-20 px-3 py-1.5 text-right font-normal">
                      Rows
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {page.entries.map((entry) => {
                    const current = selected?.id === entry.id;
                    return (
                      <tr key={entry.id} aria-selected={current ? true : undefined} className="border-b border-line hover:bg-raised aria-selected:bg-raised">
                        <td className="px-3 py-1.5 font-mono text-xs whitespace-nowrap text-muted tabular-nums">{when(entry.at)}</td>
                        <td className="px-3 py-1.5">{ENGINE_NAMES[entry.engine]}</td>
                        <td className="px-3 py-1.5">
                          <span className="flex items-center gap-1.5 whitespace-nowrap">
                            <StatusIcon status={entry.status} />
                            {describeAction(entry)}
                          </span>
                        </td>
                        <td className="px-3 py-1.5">
                          <button
                            type="button"
                            className="block w-full cursor-pointer truncate text-left font-mono text-xs"
                            onClick={() => setSelectedId(entry.id)}
                            title="Show the details"
                          >
                            {entry.query.replace(/\s+/g, ' ')}
                          </button>
                        </td>
                        <td
                          className="px-3 py-1.5 text-right font-mono text-xs tabular-nums"
                          title={entry.durationMeasurement ? MEASURED_BY[entry.durationMeasurement] : undefined}
                        >
                          {duration(entry)}
                          {entry.durationMeasurement === 'database' && <span className="ml-1 text-faint">db</span>}
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono text-xs tabular-nums">
                          {entry.rowCount === null ? '\u2014' : formatCount(entry.rowCount)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {page.entries.length === 0 && <p className="p-4 text-muted">No entry matches these filters.</p>}
            </div>
            <Pagination page={page} onChange={setOffset} />
          </div>
          {selected && <EntryDetail key={selected.id} entry={selected} onDelete={(entry) => void remove(entry)} />}
        </div>
      )}
    </div>
  );
}

function StatusIcon({ status }: { status: HistoryStatus }) {
  if (status === 'failed') return <CircleExclamationPoint size={13} className="shrink-0 text-down" aria-label="Failed" />;
  if (status === 'cancelled') return <CircleSlash size={13} className="shrink-0 text-warn" aria-label="Cancelled" />;
  return <CircleCheck size={13} className="shrink-0 text-up" aria-label="Succeeded" />;
}

/** Where the history is kept, so nobody expects it to survive a restart when it will not. */
function StorageNote({ page }: { page: Page }) {
  return page.storage === 'postgres' ? (
    <span className="text-xs text-faint">Stored in PostgreSQL (qlens_meta). The newest {formatCount(page.retention)} entries are kept.</span>
  ) : (
    <span className="text-xs text-warn" title="Set POSTGRES_META_USER and POSTGRES_META_PASSWORD, then run npm run db:seed, to keep it.">
      In memory only: lost when the server stops.
    </span>
  );
}

function Pagination({ page, onChange }: { page: Page; onChange: (offset: number) => void }) {
  if (page.total === 0) return null;
  const first = page.offset + 1;
  const last = Math.min(page.offset + page.entries.length, page.total);
  return (
    <nav aria-label="History pages" className="flex items-center gap-2 border-t border-line bg-panel px-3 py-1.5 text-xs text-muted">
      <span className="tabular-nums">
        {formatCount(first)}&ndash;{formatCount(last)} of {formatCount(page.total)}
      </span>
      <span className="ml-auto flex gap-1">
        <button
          type="button"
          className="button"
          disabled={page.offset === 0}
          onClick={() => onChange(Math.max(0, page.offset - page.limit))}
          aria-label="Newer entries"
        >
          <ChevronLeft size={14} aria-hidden="true" />
          Newer
        </button>
        <button type="button" className="button" disabled={last >= page.total} onClick={() => onChange(page.offset + page.limit)} aria-label="Older entries">
          Older
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </span>
    </nav>
  );
}

const optional = (value: number | null | undefined, format: (value: number) => string) => (value === null || value === undefined ? null : format(value));

function EntryDetail({ entry, onDelete }: { entry: HistoryEntry; onDelete: (entry: HistoryEntry) => void }) {
  const workspace = useWorkspace();
  const [saving, setSaving] = useState<{
    engine: DatabaseEngine;
    text: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [benchmark, setBenchmark] = useState<Benchmark | 'loading' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { metrics } = entry;

  const open = () => {
    workspace.openQuery(entry.engine, entry.query);
    navigate('workspace');
  };
  const runAgain = () => {
    workspace.openQuery(entry.engine, entry.query);
    if (entry.action === 'run') void workspace.run(entry.query, entry.engine);
    else if (entry.action === 'explain')
      void workspace.explain(entry.query, entry.mode ?? 'estimated', {
        target: entry.engine,
      });
    else if (entry.action === 'advise') void workspace.analyze(entry.query, entry.mode ?? 'actual', entry.engine);
    navigate(entry.action === 'benchmark' ? 'benchmarks' : 'workspace');
  };
  const openPlan = async () => {
    try {
      const result = await fetchHistoryPlan(entry.id);
      workspace.showStoredPlan(entry.engine, entry.query, result);
      navigate('plans');
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const showBenchmark = async (id: string) => {
    setBenchmark('loading');
    try {
      setBenchmark(await fetchBenchmark(id));
    } catch (error) {
      setBenchmark(null);
      setProblem(messageOf(error));
    }
  };

  const numbers: [string, string | null, string?][] = [
    ['Planning', optional(metrics.planningTimeMs, formatLatency), 'reported by PostgreSQL'],
    ['Execution', optional(metrics.executionTimeMs, formatLatency), 'reported by PostgreSQL'],
    ['Total cost', optional(metrics.totalCost, (value) => value.toLocaleString('en-US', { maximumFractionDigits: 2 })), 'planner units'],
    ['Estimated rows', optional(metrics.estimatedRows, formatCount)],
    ['Actual rows', optional(metrics.actualRows, formatCount)],
    ['Buffers hit', optional(metrics.sharedHit, formatCount), '8 kB blocks'],
    ['Buffers read', optional(metrics.sharedRead, formatCount), '8 kB blocks'],
    ['Docs examined', optional(metrics.docsExamined, formatCount)],
    ['Keys examined', optional(metrics.keysExamined, formatCount)],
    ['Returned', optional(metrics.nReturned, formatCount)],
    ['Plan steps', optional(metrics.steps, formatCount)],
    ['Warnings', optional(metrics.warnings, formatCount)],
    ['Indexes recommended', optional(metrics.recommendations, formatCount)],
    ['p95', optional(metrics.p95Ms, formatLatency)],
    ['Mean', optional(metrics.meanMs, formatLatency)],
    ['Min to max', metrics.minMs !== undefined && metrics.maxMs !== undefined ? `${formatLatency(metrics.minMs)} to ${formatLatency(metrics.maxMs)}` : null],
    [
      'Runs',
      metrics.measuredRuns !== undefined ? `${metrics.measuredRuns} measured` : null,
      metrics.warmupRuns !== undefined ? `after ${metrics.warmupRuns} warm-up` : undefined,
    ],
  ];

  return (
    <aside aria-labelledby="history-detail-title" className="flex min-h-0 flex-col border-l border-line bg-panel max-lg:border-t max-lg:border-l-0">
      <PanelHeader title={`${describeAction(entry)} on ${ENGINE_NAMES[entry.engine]}`} id="history-detail-title">
        <CopyButton text={entry.query} label="Copy the query" />
      </PanelHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-3">
        <pre className="max-h-56 overflow-auto rounded border border-line bg-page p-2.5 font-mono text-xs whitespace-pre-wrap">{entry.query}</pre>
        <dl className="grid grid-cols-2 gap-3">
          <Metric label="When" value={when(entry.at)} detail={new Date(entry.at).toLocaleDateString()} />
          <Metric
            label="Outcome"
            value={
              {
                succeeded: 'Succeeded',
                failed: 'Failed',
                cancelled: 'Cancelled',
              }[entry.status]
            }
          />
          <Metric
            label={entry.action === 'benchmark' ? 'Median' : 'Duration'}
            value={duration(entry)}
            detail={entry.durationMeasurement ? MEASURED_BY[entry.durationMeasurement] : 'not measured'}
          />
          <Metric
            label="Database time"
            value={entry.databaseDurationMs === null ? '\u2014' : formatLatency(entry.databaseDurationMs)}
            detail="measured plans only"
          />
          {entry.rowCount !== null && <Metric label="Rows" value={formatCount(entry.rowCount)} detail={entry.truncated ? 'more existed' : undefined} />}
          {numbers
            .filter(([, value]) => value !== null)
            .map(([label, value, detail]) => (
              <Metric key={label} label={label} value={value} detail={detail} />
            ))}
        </dl>
        {entry.error && (
          <div>
            <InlineError>{entry.error.message}</InlineError>
            <p className="mt-1 font-mono text-xs text-faint">{entry.error.code}</p>
          </div>
        )}
        {entry.benchmarkId && (
          <div className="space-y-2">
            {benchmark === null && (
              <button type="button" className="link text-sm" onClick={() => void showBenchmark(entry.benchmarkId as string)}>
                Show the stored benchmark
              </button>
            )}
            {benchmark === 'loading' && <p className="text-muted">Reading the benchmark</p>}
            {benchmark && benchmark !== 'loading' && <BenchmarkSummary benchmark={benchmark} />}
          </div>
        )}
        {notice && <p className="text-sm text-up">{notice}</p>}
        {problem && <InlineError>{problem}</InlineError>}
        <p className="font-mono text-xs break-all text-faint">ID {entry.id}</p>
      </div>
      <div className="flex flex-wrap gap-2 border-t border-line p-3">
        {entry.action !== 'benchmark' && (
          <button type="button" className="button-primary" onClick={runAgain}>
            {describeAction(entry).split(',')[0]} again
          </button>
        )}
        <button type="button" className="button" onClick={open}>
          <SquareTerminal size={14} aria-hidden="true" />
          Open in workspace
        </button>
        {entry.hasPlan && (
          <button type="button" className="button" onClick={() => void openPlan()}>
            <Waypoints size={14} aria-hidden="true" />
            Open stored plan
          </button>
        )}
        <button type="button" className="button" onClick={() => setSaving({ engine: entry.engine, text: entry.query })}>
          <Bookmark size={14} aria-hidden="true" />
          Save query
        </button>
        {confirmDelete ? (
          <span className="flex items-center gap-2">
            <button type="button" className="button" onClick={() => onDelete(entry)}>
              Delete entry
            </button>
            <button type="button" className="button" onClick={() => setConfirmDelete(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button type="button" className="button" onClick={() => setConfirmDelete(true)} aria-label="Delete this entry">
            <Trash size={14} aria-hidden="true" />
            Delete
          </button>
        )}
      </div>
      <SaveQueryDialog
        query={saving}
        onClose={() => setSaving(null)}
        onSaved={(saved) => {
          setSaving(null);
          setNotice(`Saved as "${saved.name}".`);
        }}
      />
    </aside>
  );
}

function BenchmarkSummary({ benchmark }: { benchmark: Benchmark }) {
  const { statistics, environment, config } = benchmark;
  const steps = benchmark.plan?.nodes.map(({ operation, target }) => (target ? `${operation} ${target}` : operation)) ?? [];
  return (
    <section aria-label="Stored benchmark" className="space-y-2 rounded border border-line p-2.5">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <Gauge size={14} aria-hidden="true" />
        Benchmark
        {config.tag ? <span className="font-mono text-xs text-faint"> {config.tag}</span> : null}
      </p>
      <dl className="grid grid-cols-2 gap-2">
        <Metric label="Median" value={statistics ? formatLatency(statistics.medianMs) : '\u2014'} detail={MEASURED_BY[config.measurement]} />
        <Metric label="p95" value={statistics ? formatLatency(statistics.p95Ms) : '\u2014'} />
        <Metric
          label="Dataset"
          value={environment.dataset ? environment.dataset.size : '\u2014'}
          detail={environment.dataset ? `${formatCount(environment.dataset.orders)} orders` : undefined}
        />
        <Metric label="Indexes" value={formatCount(environment.indexes.length)} detail="on what the plan read" />
      </dl>
      {steps.length > 0 && <p className="font-mono text-xs text-muted">{steps.join(' \u2190 ')}</p>}
    </section>
  );
}

function SavedQueries() {
  const workspace = useWorkspace();
  const [state, setState] = useState<{ phase: 'loading' } | { phase: 'ready'; saved: SavedQuery[] } | { phase: 'failed'; message: string }>({
    phase: 'loading',
  });
  const [version, setVersion] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    fetchSavedQueries().then(
      (saved) => current && setState({ phase: 'ready', saved }),
      (error: unknown) => current && setState({ phase: 'failed', message: messageOf(error) }),
    );
    return () => {
      current = false;
    };
  }, [version]);

  if (state.phase === 'loading') return <Loading>Reading the saved queries</Loading>;
  if (state.phase === 'failed')
    return (
      <div className="p-4">
        <InlineError>{state.message}</InlineError>
      </div>
    );
  if (state.saved.length === 0) {
    return (
      <EmptyState icon={<Bookmark size={22} />} title="No saved queries">
        Save a query from the workspace or from a history entry, and it is listed here by name.
      </EmptyState>
    );
  }

  async function remove(saved: SavedQuery) {
    try {
      await deleteSavedQuery(saved.id);
      setProblem(null);
      setVersion((current) => current + 1);
    } catch (error) {
      setProblem(messageOf(error));
    }
  }

  return (
    <div className="min-h-0 overflow-auto">
      {problem && (
        <div className="p-3">
          <InlineError>{problem}</InlineError>
        </div>
      )}
      <ul className="divide-y divide-line">
        {state.saved.map((saved) => (
          <li key={saved.id} className="grid gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div className="min-w-0">
              <p className="font-medium">
                {saved.name}{' '}
                <span className="text-xs font-normal text-faint">
                  {ENGINE_NAMES[saved.engine]}, saved {new Date(saved.createdAt).toLocaleDateString()}
                </span>
              </p>
              <p className="truncate font-mono text-xs text-muted">{saved.query.replace(/\s+/g, ' ')}</p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                className="button-primary"
                onClick={() => {
                  workspace.openQuery(saved.engine, saved.query);
                  void workspace.run(saved.query, saved.engine);
                  navigate('workspace');
                }}
              >
                Run
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  workspace.openQuery(saved.engine, saved.query);
                  navigate('workspace');
                }}
              >
                <SquareTerminal size={14} aria-hidden="true" />
                Open
              </button>
              <button type="button" className="button" onClick={() => void remove(saved)} aria-label={`Delete the saved query ${saved.name}`}>
                <Trash size={14} aria-hidden="true" />
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
