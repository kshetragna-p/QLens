import { useCallback, useState } from 'react';
import type { ApiError } from '../../api/databases';
import type { DatabaseEngine } from '../../types/engine';
import type { PlanMode, PlanResult } from '../../types/plan';
import { ENGINE_NAMES, formatLatency } from '../../utils/format';
import { formatPlanTime } from '../../utils/plan-format';
import { QueryFailure } from '../workbench/ResultPanel';
import { Segmented } from '../ui/Segmented';
import { EmptyState, Loading } from '../ui/States';
import { CATEGORY_COLOURS, CATEGORY_NAMES, type PlanCategory } from '../../utils/plan-category';
import { PlanCanvas } from './PlanCanvas';
import { PlanInspector } from './PlanInspector';

export type PlanOutcome =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'done'; result: PlanResult }
  | { phase: 'failed'; error: ApiError };

interface PlanPanelProps {
  engine: DatabaseEngine;
  mode: PlanMode;
  outcome: PlanOutcome;
  /** The query has been edited since this plan was made. */
  stale: boolean;
  onModeChange: (mode: PlanMode) => void;
  onExplainAgain: () => void;
  /** A node to select when the plan opens, for example from the index advisor's evidence. */
  focusNodeId?: string | null;
}

const MODE_TEXT: Record<DatabaseEngine, Record<PlanMode, string>> = {
  postgres: {
    estimated: 'EXPLAIN: the plan PostgreSQL would choose. The query does not run.',
    actual: 'EXPLAIN ANALYZE: runs the query and measures every step, inside a read-only transaction.',
  },
  mongodb: {
    estimated: 'The plan MongoDB would choose. The command does not run.',
    actual: 'Runs the command with executionStats and measures every stage.',
  },
};

export default function PlanPanel({ engine, mode, outcome, stale, onModeChange, onExplainAgain, focusNodeId = null }: PlanPanelProps) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-3 py-1.5">
        <Segmented
          label="Plan type"
          value={mode}
          onChange={onModeChange}
          options={[
            { value: 'estimated', label: 'Estimated' },
            { value: 'actual', label: 'Actual' },
          ]}
        />
        <p className="min-w-0 flex-1 text-xs text-muted">{MODE_TEXT[engine][mode]}</p>
        <CategoryLegend />
      </div>
      {stale && outcome.phase !== 'running' && outcome.phase !== 'idle' && (
        <p className="border-b border-line px-3 py-1.5 text-xs text-warn">
          The query has changed since this plan was made.{' '}
          <button type="button" className="link" onClick={onExplainAgain}>
            Explain the new query
          </button>
        </p>
      )}
      <div className="min-h-0 flex-1">
        <PlanBody engine={engine} outcome={outcome} focusNodeId={focusNodeId} />
      </div>
    </div>
  );
}

function PlanBody({ engine, outcome, focusNodeId }: { engine: DatabaseEngine; outcome: PlanOutcome; focusNodeId: string | null }) {
  switch (outcome.phase) {
    case 'idle':
      return (
        <EmptyState title="No plan yet">
          Explain shows how {ENGINE_NAMES[engine]} would run the query. Analyze runs it and measures every step.
        </EmptyState>
      );
    case 'running':
      return <Loading>Asking {ENGINE_NAMES[engine]} for its plan</Loading>;
    case 'failed':
      return <QueryFailure error={outcome.error} />;
    case 'done':
      // A new plan starts with nothing selected and nothing collapsed.
      return <PlanView key={`${outcome.result.queryId}-${focusNodeId ?? ''}`} result={outcome.result} focusNodeId={focusNodeId} />;
  }
}

function PlanView({ result, focusNodeId }: { result: PlanResult; focusNodeId: string | null }) {
  const { plan } = result;
  const [selectedId, setSelectedId] = useState<string | null>(focusNodeId);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const selected = plan.nodes.find(({ id }) => id === selectedId) ?? null;

  const toggle = useCallback((id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const select = useCallback(
    (id: string | null) => {
      setSelectedId(id);
      // A node chosen from the list of signals may be hidden inside a collapsed subtree.
      if (id) setCollapsed((current) => withoutAncestorsOf(plan.nodes, id, current));
    },
    [plan.nodes],
  );

  const warnings = plan.diagnostics.filter(({ severity }) => severity === 'warning').length;
  const time = plan.summary.executionTimeMs;

  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_24rem_auto] lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)] lg:grid-rows-[auto_minmax(0,1fr)]">
      <p role="status" className="border-b border-line px-3 py-1.5 text-xs tabular-nums lg:col-span-2">
        <span className="font-semibold">
          {plan.nodes.length} {plan.nodes.length === 1 ? 'step' : 'steps'}
          {time !== null &&
            `, ${plan.engine === 'postgres' ? formatPlanTime(time) : `${time} ms`} reported by the database`}
          {warnings > 0 && `, ${warnings} ${warnings === 1 ? 'signal' : 'signals'}`}.
        </span>
        <span className="text-muted">
          {' '}
          Round trip {formatLatency(result.applicationDurationMs)}, measured by QLens.
        </span>
      </p>
      <div className="min-h-0 border-b border-line lg:border-r lg:border-b-0">
        <PlanCanvas plan={plan} selectedId={selectedId} collapsed={collapsed} onSelect={select} onToggle={toggle} />
      </div>
      <div className="min-h-80 lg:min-h-0">
        <PlanInspector plan={plan} selected={selected} onSelect={select} />
      </div>
    </div>
  );
}

function withoutAncestorsOf(
  nodes: { id: string; parentId: string | null }[],
  id: string,
  collapsed: ReadonlySet<string>,
) {
  const parents = new Map(nodes.map((node) => [node.id, node.parentId]));
  const next = new Set(collapsed);
  for (let parent = parents.get(id); parent; parent = parents.get(parent)) next.delete(parent);
  return next.size === collapsed.size ? collapsed : next;
}

const LEGEND: PlanCategory[] = ['scan', 'index', 'join'];

/** Only data access is coloured; the legend names those three, and each card names its own kind. */
function CategoryLegend() {
  return (
    <ul aria-label="Step colours" className="flex items-center gap-3 text-xs text-muted max-xl:hidden">
      {LEGEND.map((category) => (
        <li key={category} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-1 rounded-sm" style={{ background: CATEGORY_COLOURS[category] }} />
          {CATEGORY_NAMES[category]}
        </li>
      ))}
    </ul>
  );
}
