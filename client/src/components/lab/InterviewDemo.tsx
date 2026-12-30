import { ChevronLeft, ChevronRight, CircleCheck, CircleSlash, Pause, Play, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ExperimentState } from '../../hooks/useExperiment';
import { formatCount } from '../../utils/format';
import { describeStep, LAB_RUNS, labIndexName, type LabExperiment } from '../../utils/lab';
import type { StepId } from './ExperimentRunner';

export interface Stage {
  title: string;
  /** Seconds from the start of the demo. */
  start: number;
  end: number;
  step: StepId;
  /** What to do on screen. */
  action: string;
  points: string[];
}

/** A five-minute script over one experiment. The times are targets, not limits. */
export function interviewStages(experiment: LabExperiment, orders: number | null): Stage[] {
  const index = labIndexName(experiment.engine, experiment.optimization.target, experiment.optimization.columns);
  const columns = experiment.optimization.columns.map(({ name }) => name).join(', ');
  const database = experiment.engine === 'postgres' ? 'PostgreSQL' : 'MongoDB';
  return [
    {
      title: 'Set the scene',
      start: 0,
      end: 45,
      step: 'problem',
      action: 'Show the problem, the schema and the query.',
      points: [
        `QLens runs real queries against ${database}${orders ? ` on a seeded dataset of ${formatCount(orders)} orders` : ''}. Nothing on screen is simulated.`,
        experiment.problem,
        `Hypothesis: ${experiment.expectedIssue}`,
      ],
    },
    {
      title: 'Measure the baseline',
      start: 45,
      end: 90,
      step: 'baseline',
      action: 'Click "Measure the baseline" and read the result while it runs.',
      points: [
        `${LAB_RUNS.warmupRuns} warm-up runs fill the caches, then ${LAB_RUNS.measuredRuns} measured runs. I report the median and p95, because one run is noise.`,
        `The plan of the profiling run should show ${experiment.before.map(describeStep).join(' and ')}.`,
        experiment.measurement === 'database'
          ? 'The time is the database\u2019s own execution time, so the network does not blur it.'
          : 'The time is the round trip, because MongoDB reports database time in whole milliseconds.',
      ],
    },
    {
      title: 'Diagnose and propose',
      start: 90,
      end: 135,
      step: 'optimization',
      action: 'Point at the scan in the plan, then at the suggested index.',
      points: [
        `The expensive step reads far more than it returns. An index on ${experiment.optimization.target} (${columns}) should avoid that.`,
        experiment.optimization.rationale,
        'The trade-off: every index costs storage and slows writes, so I add one for a measured reason, not by default.',
      ],
    },
    {
      title: 'Create the index safely',
      start: 135,
      end: 165,
      step: 'optimization',
      action: 'Click "Create the index", read the exact command aloud, then confirm.',
      points: [
        `The server prepares the exact command for ${index} and a one-time token. Nothing runs until I confirm.`,
        'It runs as a separate maintenance user that may only create and drop indexes named qlens_, so the demo cannot damage the data.',
      ],
    },
    {
      title: 'Measure again',
      start: 165,
      end: 225,
      step: 'optimized',
      action: 'Click "Measure with the index". Same query, same settings.',
      points: [
        'Identical settings, so the only difference is the index.',
        experiment.gone.length > 0
          ? `I expect ${experiment.gone.map(describeStep).join(' and ')} to disappear and a step on ${index} to appear. Let\u2019s see what actually happens.`
          : `I expect a step on ${index} to appear.`,
      ],
    },
    {
      title: 'Compare honestly',
      start: 225,
      end: 270,
      step: 'comparison',
      action: 'Read the medians, the speed-up and the p-value.',
      points: [
        'The verdict comes from a Mann-Whitney U test, so a difference is only called faster when it is unlikely to be chance.',
        'QLens also checks that both versions returned the same rows: an optimization that changes the answer is a bug.',
        'If it did not improve, I show the real result and explain why, for example a small table that already fits in memory.',
      ],
    },
    {
      title: 'Reset and limits',
      start: 270,
      end: 300,
      step: 'reset',
      action: 'Click "Reset the experiment" and confirm the drop.',
      points: [
        'Reset drops the index, so the demo is reproducible for the next person.',
        'Limits: one machine, warm caches, a synthetic dataset. Next I would watch the same query in Monitoring under load and in pg_stat_statements.',
      ],
    },
  ];
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const TOTAL = 300;

interface InterviewDemoProps {
  experiments: LabExperiment[];
  experiment: LabExperiment;
  onSelect: (id: string) => void;
  state: ExperimentState;
  connected: boolean;
  stage: number;
  onStage: (stage: number) => void;
}

export function InterviewDemo({ experiments, experiment, onSelect, state, connected, stage, onStage }: InterviewDemoProps) {
  const stages = interviewStages(experiment, state.dataset?.orders ?? null);
  const current = stages[stage] ?? stages[0];
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [banked, setBanked] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (startedAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [startedAt]);

  const elapsed = banked + (startedAt === null ? 0 : (now - startedAt) / 1000);
  const running = startedAt !== null;
  const start = () => {
    setNow(Date.now());
    setStartedAt(Date.now());
  };
  const pause = () => {
    setBanked(elapsed);
    setStartedAt(null);
  };
  const restart = () => {
    setBanked(0);
    setStartedAt(null);
    onStage(0);
  };
  const go = (next: number) => {
    onStage(next);
    const target = stages[next];
    if (target) document.getElementById(`lab-step-${target.step}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const checks: [string, boolean][] = [
    [`${experiment.engine === 'postgres' ? 'PostgreSQL' : 'MongoDB'} is connected`, connected],
    ['Index controls are on', state.overview?.controlsEnabled ?? false],
    ['A standard dataset is loaded', Boolean(state.dataset && state.dataset.size !== 'custom')],
    ['The experiment starts clean (Reset at the end of the page, if not)', !state.before && !state.after && !state.indexExists],
  ];
  const behind = current && elapsed > current.end + 15;

  if (!current) return null;
  return (
    <section aria-labelledby="interview-title" className="space-y-3 rounded border border-brand/50 bg-raised p-4">
      <div className="flex items-baseline gap-3">
        <h2 id="interview-title" className="font-medium">
          Interview demo
        </h2>
        <span className="ml-auto font-mono text-lg tabular-nums">
          {clock(elapsed)} <span className="text-sm text-faint">/ {clock(TOTAL)}</span>
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded bg-field"
        role="progressbar"
        aria-label="Time used"
        aria-valuemin={0}
        aria-valuemax={TOTAL}
        aria-valuenow={Math.round(Math.min(elapsed, TOTAL))}
      >
        <div className={`h-full ${elapsed > TOTAL ? 'bg-warn' : 'bg-brand'}`} style={{ width: `${Math.min(100, (elapsed / TOTAL) * 100)}%` }} />
      </div>
      <div className="flex flex-wrap gap-2">
        {running ? (
          <button type="button" className="button" onClick={pause}>
            <Pause size={14} aria-hidden="true" />
            Pause
          </button>
        ) : (
          <button type="button" className="button-primary" onClick={start}>
            <Play size={14} aria-hidden="true" />
            {elapsed > 0 ? 'Resume' : 'Start the timer'}
          </button>
        )}
        <button type="button" className="button" onClick={restart} aria-label="Restart the timer and the script">
          <RotateCcw size={14} aria-hidden="true" />
          Restart
        </button>
      </div>
      <label className="block text-sm">
        <span className="mb-1 block text-muted">Experiment</span>
        <select className="field w-full" value={experiment.id} disabled={elapsed > 0} onChange={(event) => onSelect(event.target.value)}>
          {experiments.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title} ({item.engine === 'postgres' ? 'PostgreSQL' : 'MongoDB'})
            </option>
          ))}
        </select>
      </label>

      {elapsed === 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Before you start">
          {checks.map(([label, ok]) => (
            <li key={label} className={`flex items-center gap-1.5 ${ok ? 'text-muted' : 'text-warn'}`}>
              {ok ? <CircleCheck size={14} className="text-up" aria-hidden="true" /> : <CircleSlash size={14} aria-hidden="true" />}
              {label}
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-3">
        <ol className="space-y-0.5 text-sm" aria-label="Script">
          {stages.map((item, position) => (
            <li key={item.title}>
              <button
                type="button"
                aria-current={position === stage ? 'step' : undefined}
                onClick={() => go(position)}
                className="flex w-full cursor-pointer items-baseline gap-2 rounded px-2 py-1 text-left text-muted hover:bg-field aria-[current=step]:bg-field aria-[current=step]:text-ink"
              >
                <span className="w-9 shrink-0 font-mono text-xs text-faint tabular-nums">{clock(item.start)}</span>
                {item.title}
              </button>
            </li>
          ))}
        </ol>
        <div className="space-y-2">
          <p className="font-medium">
            {current.title}{' '}
            <span className="font-mono text-xs font-normal text-faint">
              {clock(current.start)}&ndash;{clock(current.end)}
            </span>
            {behind && <span className="ml-2 text-xs font-normal text-warn">behind the plan by {Math.round(elapsed - current.end)} s</span>}
          </p>
          <p className="text-sm text-brand">{current.action}</p>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {current.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          <div className="flex gap-2 pt-1">
            <button type="button" className="button" disabled={stage === 0} onClick={() => go(stage - 1)}>
              <ChevronLeft size={14} aria-hidden="true" />
              Back
            </button>
            <button type="button" className="button" disabled={stage === stages.length - 1} onClick={() => go(stage + 1)}>
              Next
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
