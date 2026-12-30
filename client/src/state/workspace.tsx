import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { adviseQuery, ApiError, explainQuery, runQuery } from '../api/databases';
import type { AdviceOutcome } from '../components/advisor/AdvisorPanel';
import type { PlanOutcome } from '../components/plans/PlanPanel';
import type { QueryOutcome } from '../components/workbench/ResultPanel';
import { useBenchmarks } from '../hooks/useBenchmarks';
import type { DatabaseEngine } from '../types/engine';
import type { PlanMode, PlanResult } from '../types/plan';
import { EXAMPLES } from '../utils/examples';
import { useSettings } from './settings';

/** The workspace's output tabs. */
export type OutputTab = 'results' | 'plan' | 'profile' | 'raw';

/** The last reply of each kind, for the Raw tab. Kept as it arrived. */
export type RawResponses = Partial<Record<'run' | 'explain' | 'advise', { at: string; body: unknown }>>;

export interface EngineWork {
  draft: string;
  /** The text of the last request. Once the draft differs, an error mark is out of date. */
  submitted: string;
  result: QueryOutcome;
  planMode: PlanMode;
  plans: Record<PlanMode, PlanOutcome>;
  planTexts: Record<PlanMode, string>;
  /** A plan node to select when the plan opens, from the advisor's evidence. */
  focusNodeId: string | null;
  advice: AdviceOutcome;
  adviceText: string;
  raw: RawResponses;
}

const initialWork = (engine: DatabaseEngine): EngineWork => ({
  draft: EXAMPLES[engine][0]?.query ?? '',
  submitted: '',
  result: { phase: 'idle' },
  planMode: 'estimated',
  plans: { estimated: { phase: 'idle' }, actual: { phase: 'idle' } },
  planTexts: { estimated: '', actual: '' },
  focusNodeId: null,
  advice: { phase: 'idle' },
  adviceText: '',
  raw: {},
});

const toApiError = (error: unknown) => (error instanceof ApiError ? error : new ApiError('UNKNOWN', String(error)));

/**
 * Everything the sections share: the chosen database, the query in the editor, and the last
 * result, plan and advice for it. Kept per engine, so switching back finds the work where it was.
 * One provider and plain React state: no global store library is needed for one user's session.
 */
function useWorkspaceState() {
  const { settings } = useSettings();
  const [engine, setEngine] = useState<DatabaseEngine>('postgres');
  const [work, setWork] = useState<Record<DatabaseEngine, EngineWork>>({ postgres: initialWork('postgres'), mongodb: initialWork('mongodb') });
  const [outputTab, setOutputTab] = useState<OutputTab>('results');
  // Bumped after anything that adds to the server's history, so lists refresh.
  const [activity, setActivity] = useState(0);
  const benchmarks = useBenchmarks(settings.benchmark);

  const update = useCallback(
    (target: DatabaseEngine, change: (current: EngineWork) => EngineWork) =>
      setWork((current) => ({ ...current, [target]: change(current[target]) })),
    [],
  );
  const touched = useCallback(() => setActivity((current) => current + 1), []);

  const setDraft = useCallback((text: string, target: DatabaseEngine = engine) => update(target, (current) => ({ ...current, draft: text })), [engine, update]);

  /** Opens a query in the workspace, on its own engine. */
  const openQuery = useCallback(
    (target: DatabaseEngine, text: string) => {
      setEngine(target);
      update(target, (current) => ({ ...current, draft: text }));
    },
    [update],
  );

  const run = useCallback(
    // The target is kept for the request, so a reply after a switch of engine lands in the right place.
    async (text: string, target: DatabaseEngine = engine) => {
      if (work[target].result.phase === 'running') return;
      setOutputTab('results');
      update(target, (current) => ({ ...current, submitted: text, result: { phase: 'running' } }));
      try {
        const result = await runQuery(target, text, { maxRows: settings.maxRows, timeoutMs: settings.queryTimeoutMs });
        update(target, (current) => ({ ...current, result: { phase: 'done', result }, raw: { ...current.raw, run: { at: result.executedAt, body: result } } }));
      } catch (error) {
        update(target, (current) => ({ ...current, result: { phase: 'failed', error: toApiError(error) } }));
      }
      touched();
    },
    [engine, work, update, settings.maxRows, settings.queryTimeoutMs, touched],
  );

  const explain = useCallback(
    async (text: string, mode: PlanMode, options: { showTab?: boolean; target?: DatabaseEngine } = {}) => {
      const target = options.target ?? engine;
      if (work[target].plans[mode].phase === 'running') return;
      if (options.showTab !== false) setOutputTab('plan');
      update(target, (current) => ({
        ...current,
        submitted: text,
        planMode: mode,
        focusNodeId: null,
        planTexts: { ...current.planTexts, [mode]: text },
        plans: { ...current.plans, [mode]: { phase: 'running' } },
      }));
      try {
        const result = await explainQuery(target, text, mode);
        update(target, (current) => ({
          ...current,
          plans: { ...current.plans, [mode]: { phase: 'done', result } },
          raw: { ...current.raw, explain: { at: result.executedAt, body: result } },
        }));
      } catch (error) {
        update(target, (current) => ({ ...current, plans: { ...current.plans, [mode]: { phase: 'failed', error: toApiError(error) } } }));
      }
      touched();
    },
    [engine, work, update, touched],
  );

  /** Runs the query with measurement and applies the index rules: plan, profile and advice in one request. */
  const analyze = useCallback(
    async (text: string, mode: PlanMode = 'actual', target: DatabaseEngine = engine) => {
      if (work[target].advice.phase === 'running') return;
      update(target, (current) => ({
        ...current,
        submitted: text,
        adviceText: text,
        advice: { phase: 'running' },
        planMode: mode,
        focusNodeId: null,
        planTexts: { ...current.planTexts, [mode]: text },
        plans: { ...current.plans, [mode]: { phase: 'running' } },
      }));
      try {
        const result = await adviseQuery(target, text, mode);
        // The advice comes with its plan, so the plan tabs show the same one as evidence.
        update(target, (current) => ({
          ...current,
          advice: { phase: 'done', result },
          plans: { ...current.plans, [mode]: { phase: 'done', result } },
          raw: { ...current.raw, advise: { at: result.executedAt, body: result } },
        }));
      } catch (error) {
        const failure = toApiError(error);
        update(target, (current) => ({
          ...current,
          advice: { phase: 'failed', error: failure },
          plans: { ...current.plans, [mode]: { phase: 'failed', error: failure } },
        }));
      }
      touched();
    },
    [engine, work, update, touched],
  );

  /** Shows a plan kept in the history, as if it had just been explained. Nothing runs. */
  const showStoredPlan = useCallback(
    (target: DatabaseEngine, text: string, result: PlanResult) => {
      setEngine(target);
      update(target, (current) => ({
        ...current,
        draft: text,
        submitted: text,
        planMode: result.mode,
        focusNodeId: null,
        planTexts: { ...current.planTexts, [result.mode]: text },
        plans: { ...current.plans, [result.mode]: { phase: 'done', result } },
      }));
    },
    [update],
  );

  const setPlanMode = useCallback((mode: PlanMode) => update(engine, (current) => ({ ...current, planMode: mode })), [engine, update]);

  /** Selects a plan node from elsewhere, such as the advisor's evidence. */
  const focusNode = useCallback(
    (nodeId: string | null) => update(engine, (current) => ({ ...current, focusNodeId: nodeId, planMode: current.advice.phase === 'done' ? current.advice.result.mode : current.planMode })),
    [engine, update],
  );

  return {
    engine,
    setEngine,
    work: work[engine],
    workFor: (target: DatabaseEngine) => work[target],
    setDraft,
    openQuery,
    run,
    explain,
    analyze,
    showStoredPlan,
    setPlanMode,
    focusNode,
    outputTab,
    setOutputTab,
    activity,
    touched,
    benchmarks,
  };
}

export type Workspace = ReturnType<typeof useWorkspaceState>;

const WorkspaceContext = createContext<Workspace | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  return <WorkspaceContext value={useWorkspaceState()}>{children}</WorkspaceContext>;
}

export function useWorkspace(): Workspace {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return value;
}

export { databaseStatus } from './health';
