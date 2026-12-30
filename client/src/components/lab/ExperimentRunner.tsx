import { CircleCheck, CircleSlash, Gauge, KeyRound, LoaderCircle, RotateCcw, ScanSearch, TriangleExclamationPoint } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { IndexChangeRequest } from '../../api/databases';
import { navigate } from '../../app/sections';
import type { useExperiment } from '../../hooks/useExperiment';
import { useDatabaseStatus } from '../../state/health';
import { useWorkspace } from '../../state/workspace';
import type { Benchmark, Comparison } from '../../types/benchmark';
import { ENGINE_NAMES, formatCount, formatLatency } from '../../utils/format';
import { checkPlan, classify, describeStep, LAB_RUNS, planSteps, type LabExperiment, type Outcome } from '../../utils/lab';
import { ConfirmChangeDialog } from '../advisor/ConfirmChangeDialog';
import { InlineError, Metric } from '../ui/States';
import { SizeResults } from './SizeResults';

export type StepId = 'problem' | 'baseline' | 'optimization' | 'optimized' | 'comparison' | 'concept' | 'reset';

interface ExperimentRunnerProps {
  experiment: LabExperiment;
  /** From useExperiment(experiment), owned by the page so an interview script can read it too. */
  controller: ReturnType<typeof useExperiment>;
  /** The step an interview demo is on, highlighted. */
  highlight?: StepId | null;
}

const MEASURED = { database: 'database time', application: 'application time (round trip)' } as const;

export function ExperimentRunner({ experiment, controller, highlight = null }: ExperimentRunnerProps) {
  const workspace = useWorkspace();
  const statuses = useDatabaseStatus();
  const { state, refresh, measure, clearResults } = controller;
  const [change, setChange] = useState<{ key: number; request: IndexChangeRequest; then?: () => void } | null>(null);
  const [confirmClear, setConfirmClear] = useState<false | 'size' | 'all'>(false);
  const { engine } = experiment;
  const connected = statuses[engine] === 'up';
  const { before, after, comparison, dataset, indexExists, indexName, overview } = state;

  const baselineCheck = checkPlan(before?.plan ?? null, indexName, experiment.before, []);
  const afterCheck = checkPlan(after?.plan ?? null, indexName, [], experiment.gone);
  const outcome = classify(afterCheck, comparison);
  const running = before?.status === 'running' || after?.status === 'running';
  const customDataset = dataset?.size === 'custom';
  const controlsOff = overview && !overview.controlsEnabled ? (overview.controlsProblem ?? 'Index controls are off.') : null;

  const createIndex = () =>
    setChange({ key: Date.now(), request: { action: 'create', target: experiment.optimization.target, columns: experiment.optimization.columns } });
  const dropIndex = (then?: () => void) =>
    setChange({ key: Date.now(), request: { action: 'drop', target: experiment.optimization.target, indexName }, ...(then && { then }) });
  // Across sizes, results are kept: they are the point. Reset only drops the index.
  const reset = () => {
    if (experiment.acrossSizes) dropIndex(() => void refresh());
    else if (indexExists) dropIndex(() => void clearResults());
    else setConfirmClear('size');
  };
  const showLivePlan = () => {
    workspace.openQuery(engine, experiment.query);
    void workspace.analyze(experiment.query, 'actual', engine);
    workspace.setOutputTab('plan');
    navigate('workspace');
  };

  const unavailable = !connected
    ? `${ENGINE_NAMES[engine]} is not connected. The experiment can be read, but not run.`
    : customDataset
      ? `The loaded dataset (${formatCount(dataset.orders)} orders) is not one of the standard sizes. Load one with npm run db:seed.`
      : null;

  return (
    <div className="space-y-3">
      {state.phase === 'failed' && <InlineError>{state.message}</InlineError>}
      {state.phase === 'ready' && state.message && <InlineError>{state.message}</InlineError>}
      {unavailable && (
        <p className="flex items-start gap-2 rounded border border-line bg-panel p-3 text-warn">
          <CircleSlash size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
          {unavailable}
        </p>
      )}

      <Step id="problem" number={1} title="The problem" highlight={highlight} done>
        <p>{experiment.problem}</p>
        <div className="grid gap-3 lg:grid-cols-2">
          <div>
            <p className="eyebrow mb-1">Relevant schema</p>
            <pre className="overflow-x-auto rounded border border-line bg-page p-2.5 font-mono text-xs whitespace-pre">{experiment.schema}</pre>
          </div>
          <div>
            <p className="eyebrow mb-1">Initial query</p>
            <pre className="overflow-x-auto rounded border border-line bg-page p-2.5 font-mono text-xs whitespace-pre-wrap">{experiment.query}</pre>
          </div>
        </div>
        <div>
          <p className="eyebrow mb-1">The expected performance issue</p>
          <p className="text-muted">{experiment.expectedIssue}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-faint">
          <span>
            Dataset now:{' '}
            {dataset
              ? dataset.size === 'custom'
                ? `custom, ${formatCount(dataset.orders)} orders`
                : `${dataset.size}, ${formatCount(dataset.orders)} orders`
              : 'reading'}
            .
          </span>
          <span>
            Each benchmark: {LAB_RUNS.warmupRuns} warm-up and {LAB_RUNS.measuredRuns} measured runs, {MEASURED[experiment.measurement]}.
          </span>
          <button
            type="button"
            className="link ml-auto"
            onClick={() => {
              workspace.openQuery(engine, experiment.query);
              navigate('workspace');
            }}
          >
            Open in the workspace
          </button>
        </div>
      </Step>

      <Step id="baseline" number={2} title="Baseline: profile and benchmark" highlight={highlight} done={before?.status === 'done'}>
        {indexExists && !before && (
          <Notice>
            The index {indexName} already exists, so a baseline now would not measure the problem. Drop it first.{' '}
            <button type="button" className="link" disabled={!connected} onClick={() => dropIndex(() => void refresh())}>
              Drop the index
            </button>
          </Notice>
        )}
        <BenchmarkView benchmark={before} />
        {baselineCheck && baselineCheck.missing.length > 0 && (
          <Notice>
            The baseline plan does not show {baselineCheck.missing.map(describeStep).join(' or ')}, which this experiment expects. Another index may already
            serve the query; check Index Advisor. The measurements are real either way.
          </Notice>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="button-primary"
            disabled={Boolean(unavailable) || running || (indexExists && !before)}
            onClick={() => void measure('before')}
          >
            <Gauge size={14} aria-hidden="true" />
            {before ? 'Measure the baseline again' : 'Measure the baseline'}
          </button>
          <button
            type="button"
            className="button"
            disabled={!connected}
            onClick={showLivePlan}
            title="Runs EXPLAIN ANALYZE in the workspace and opens the plan tree"
          >
            <ScanSearch size={14} aria-hidden="true" />
            Show the live plan
          </button>
        </div>
        {before && indexExists && <p className="text-xs text-faint">Measuring the baseline again needs the index dropped: use Reset below.</p>}
      </Step>

      <Step id="optimization" number={3} title="Suggested optimization" highlight={highlight} done={indexExists}>
        <p>{experiment.optimization.rationale}</p>
        <dl className="grid gap-2 sm:grid-cols-2">
          <div>
            <dt className="eyebrow">Index</dt>
            <dd className="font-mono text-xs">
              {indexName} on {experiment.optimization.target} (
              {experiment.optimization.columns.map(({ name, order }) => (order === 'desc' ? `${name} desc` : name)).join(', ')})
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Status</dt>
            <dd>{indexExists ? <span className="text-up">Exists</span> : 'Not created'}</dd>
          </div>
        </dl>
        {controlsOff && <Notice>{controlsOff}</Notice>}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="button-primary"
            disabled={!connected || indexExists || before?.status !== 'done' || running || Boolean(controlsOff)}
            onClick={createIndex}
            title={before?.status !== 'done' ? 'Measure the baseline first' : undefined}
          >
            <KeyRound size={14} aria-hidden="true" />
            Create the index
          </button>
          <span className="self-center text-xs text-faint">The server shows the exact command and runs it only after you confirm.</span>
        </div>
      </Step>

      <Step id="optimized" number={4} title="Optimized: profile and benchmark" highlight={highlight} done={after?.status === 'done'}>
        <BenchmarkView benchmark={after} />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="button-primary"
            disabled={Boolean(unavailable) || running || !indexExists || before?.status !== 'done'}
            onClick={() => void measure('after')}
          >
            <Gauge size={14} aria-hidden="true" />
            {after ? 'Measure again' : 'Measure with the index'}
          </button>
          <button type="button" className="button" disabled={!connected} onClick={showLivePlan}>
            <ScanSearch size={14} aria-hidden="true" />
            Show the live plan
          </button>
        </div>
      </Step>

      <Step id="comparison" number={5} title="Measured comparison" highlight={highlight} done={Boolean(comparison)}>
        {!comparison ? (
          <p className="text-muted">{state.busy === 'comparing' ? 'Comparing' : 'Appears once both benchmarks have finished.'}</p>
        ) : (
          <ComparisonView
            experiment={experiment}
            indexName={indexName}
            comparison={comparison}
            outcome={outcome}
            remaining={afterCheck?.remaining ?? []}
            before={before}
            after={after}
          />
        )}
      </Step>

      {experiment.acrossSizes && <SizeResults experiment={experiment} benchmarks={state.benchmarks} current={dataset?.size ?? null} />}

      <Step id="concept" number={experiment.acrossSizes ? 7 : 6} title={`The concept: ${experiment.concept}`} highlight={highlight} done>
        {experiment.explanation.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </Step>

      <Step id="reset" title="Reset" highlight={highlight} done={false}>
        <p className="text-muted">
          {experiment.acrossSizes
            ? 'Drops the index, so the next size starts without it. The results of every size are kept until you delete them.'
            : 'Drops the experiment\u2019s index and deletes its stored benchmarks, so the experiment can run again from the start. Nothing else is touched.'}
        </p>
        {confirmClear ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-warn">
              {confirmClear === 'all' ? 'Delete the results of every size?' : 'Delete this experiment\u2019s stored benchmarks?'}
            </span>
            <button
              type="button"
              className="button"
              onClick={() => {
                setConfirmClear(false);
                void clearResults(confirmClear === 'all' ? 'all' : 'size');
              }}
            >
              Delete
            </button>
            <button type="button" className="button" onClick={() => setConfirmClear(false)}>
              Keep
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="button"
              disabled={
                running ||
                state.busy === 'resetting' ||
                (experiment.acrossSizes ? !indexExists : !before && !after && !indexExists) ||
                (indexExists && !connected)
              }
              onClick={reset}
            >
              <RotateCcw size={14} aria-hidden="true" />
              {state.busy === 'resetting' ? 'Resetting' : 'Reset the experiment'}
            </button>
            {experiment.acrossSizes && (
              <button type="button" className="button" disabled={running || state.benchmarks.length === 0} onClick={() => setConfirmClear('all')}>
                Delete the results of every size
              </button>
            )}
          </div>
        )}
      </Step>

      <ConfirmChangeDialog
        key={change?.key}
        engine={engine}
        request={change?.request ?? null}
        onClose={() => setChange(null)}
        onDone={() => {
          const then = change?.then;
          setChange(null);
          workspace.touched();
          if (then) then();
          else void refresh();
        }}
      />
    </div>
  );
}

function Step({
  id,
  number,
  title,
  highlight,
  done,
  children,
}: {
  id: StepId;
  number?: number;
  title: string;
  highlight: StepId | null;
  done: boolean;
  children: ReactNode;
}) {
  const active = highlight === id;
  return (
    <section
      id={`lab-step-${id}`}
      aria-labelledby={`lab-step-${id}-title`}
      className={`scroll-mt-24 space-y-3 rounded border bg-panel p-4 ${active ? 'border-brand ring-1 ring-brand' : 'border-line'}`}
    >
      <h3 id={`lab-step-${id}-title`} className="flex items-center gap-2 font-medium">
        {number !== undefined && <span className="text-faint tabular-nums">{number}.</span>}
        {title}
        {done && id !== 'problem' && id !== 'concept' && id !== 'reset' && <CircleCheck size={14} className="text-up" aria-label="Done" />}
      </h3>
      {children}
    </section>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-sm text-warn">
      <TriangleExclamationPoint size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

function BenchmarkView({ benchmark }: { benchmark: Benchmark | null }) {
  if (!benchmark) return <p className="text-muted">Not measured yet.</p>;
  if (benchmark.status === 'running') {
    const { phase, completed, total } = benchmark.progress;
    return (
      <p role="status" className="flex items-center gap-2 text-muted">
        <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        Measuring: {phase}
        {total > 0 && `, ${completed} of ${total}`}
      </p>
    );
  }
  if (benchmark.status === 'failed') return <InlineError>{benchmark.error?.message ?? 'The benchmark failed.'}</InlineError>;
  const { statistics, work, environment } = benchmark;
  const steps = planSteps(benchmark.plan);
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Metric label="Median" value={statistics ? formatLatency(statistics.medianMs) : '\u2014'} detail={MEASURED[benchmark.config.measurement]} />
        <Metric label="p95" value={statistics ? formatLatency(statistics.p95Ms) : '\u2014'} detail={`${statistics?.count ?? 0} runs`} />
        {work?.rowsRead !== null && work?.rowsRead !== undefined && <Metric label="Rows read" value={formatCount(work.rowsRead)} detail="by table scans" />}
        {work?.docsExamined !== null && work?.docsExamined !== undefined && <Metric label="Docs examined" value={formatCount(work.docsExamined)} />}
        {work?.keysExamined !== null && work?.keysExamined !== undefined && <Metric label="Keys examined" value={formatCount(work.keysExamined)} />}
        {work?.sharedHit !== null && work?.sharedHit !== undefined && (
          <Metric label="Buffers" value={formatCount(work.sharedHit + (work.sharedRead ?? 0))} detail={`${formatCount(work.sharedRead ?? 0)} read, rest hit`} />
        )}
        <Metric
          label="Measured"
          value={new Date(environment.startedAt).toLocaleTimeString()}
          detail={environment.dataset ? `${formatCount(environment.dataset.orders)} orders` : undefined}
        />
      </dl>
      {steps.length > 0 && (
        <p className="font-mono text-xs text-muted">
          <span className="text-faint">Plan of the profiling run: </span>
          {steps.join(' \u2190 ')}
        </p>
      )}
    </div>
  );
}

const OUTCOME_TEXT: Record<Outcome, { title: string; good: boolean }> = {
  'as-expected': { title: 'The plan changed as expected, and the query got measurably faster.', good: true },
  'plan-changed-not-faster': { title: 'The plan uses the index, but the measurements do not show a clear speed-up.', good: false },
  'partial-plan-change': { title: 'The plan uses the index, but a step expected to disappear is still there.', good: false },
  'plan-unchanged': { title: 'The database did not use the index for this query.', good: false },
};

interface ComparisonViewProps {
  experiment: LabExperiment;
  indexName: string;
  comparison: Comparison;
  outcome: Outcome | null;
  remaining: { operation: string; relation?: string }[];
  before: Benchmark | null;
  after: Benchmark | null;
}

function ComparisonView({ experiment, indexName, comparison, outcome, remaining, before, after }: ComparisonViewProps) {
  const result = outcome ? OUTCOME_TEXT[outcome] : null;
  const percent = comparison.percentChange;
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Metric label="Median before" value={formatLatency(comparison.medianBeforeMs)} />
        <Metric label="Median after" value={formatLatency(comparison.medianAfterMs)} />
        <Metric
          label="Speed-up"
          value={comparison.speedup === null ? '\u2014' : `${comparison.speedup.toFixed(comparison.speedup >= 10 ? 0 : 1)}\u00d7`}
          detail="before / after"
        />
        <Metric label="Change" value={percent === null ? '\u2014' : `${percent > 0 ? '+' : ''}${percent.toFixed(0)}%`} detail={comparison.verdict} />
        <Metric
          label="p-value"
          value={comparison.significance.pValue < 0.001 ? '< 0.001' : comparison.significance.pValue.toFixed(3)}
          detail={`Mann-Whitney U, \u03b1 = ${comparison.significance.alpha}`}
        />
      </dl>

      {result && (
        <div className={`rounded border p-3 ${result.good ? 'border-up/40' : 'border-warn/40'}`}>
          <p className={`flex items-start gap-2 font-medium ${result.good ? 'text-up' : 'text-warn'}`}>
            {result.good ? (
              <CircleCheck size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            ) : (
              <TriangleExclamationPoint size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            )}
            {result.title}
          </p>
          <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="eyebrow">Expected</dt>
              <dd>
                A step uses {indexName}
                {experiment.gone.length > 0 && `; no ${experiment.gone.map(describeStep).join(', no ')}`}.
              </dd>
            </div>
            <div>
              <dt className="eyebrow">Actual plan</dt>
              <dd className="font-mono text-xs">{planSteps(after?.plan ?? null).join(' \u2190 ') || '\u2014'}</dd>
            </div>
          </dl>
          {remaining.length > 0 && <p className="mt-2 text-sm text-muted">Still present: {remaining.map(describeStep).join(', ')}.</p>}
          {!result.good && (
            <div className="mt-2">
              <p className="eyebrow mb-1">Possible reasons</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
                {experiment.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <p className="eyebrow mb-1">Plan steps</p>
          <p>
            {comparison.plan.removed.length > 0 && <span className="text-muted">Removed: {comparison.plan.removed.join(', ')}. </span>}
            {comparison.plan.added.length > 0 && <span className="text-muted">Added: {comparison.plan.added.join(', ')}.</span>}
            {comparison.plan.removed.length === 0 && comparison.plan.added.length === 0 && <span className="text-muted">The same steps before and after.</span>}
          </p>
        </div>
        <div>
          <p className="eyebrow mb-1">Same result?</p>
          <p className="text-muted">{comparison.equivalence.detail}</p>
        </div>
      </div>
      {comparison.notes.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-xs text-faint">
          {comparison.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {before && after && (
        <p className="text-xs text-faint">
          Before measured {new Date(before.environment.startedAt).toLocaleString()}, after {new Date(after.environment.startedAt).toLocaleString()}.
          <button type="button" className="link ml-2" onClick={() => navigate('history')}>
            Both are in Query History
          </button>
        </p>
      )}
    </div>
  );
}
