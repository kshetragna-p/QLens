import { useState } from 'react';
import { ExperimentRunner } from '../components/lab/ExperimentRunner';
import { InterviewDemo, interviewStages } from '../components/lab/InterviewDemo';
import { ScenarioLibrary } from '../components/lab/ScenarioLibrary';
import { Segmented } from '../components/ui/Segmented';
import { StatusDot } from '../components/ui/States';
import { useExperiment } from '../hooks/useExperiment';
import { useDatabaseStatus } from '../state/health';
import { ENGINE_NAMES } from '../utils/format';
import { EXPERIMENTS, type LabExperiment } from '../utils/lab';

type Mode = 'experiments' | 'interview' | 'scenarios';

/** Experiments 1 to 5 fit a five-minute script. The sizes experiment needs reseeding between steps. */
const INTERVIEW_EXPERIMENTS = EXPERIMENTS.filter((experiment) => !experiment.acrossSizes);

export default function DemoLabPage() {
  const statuses = useDatabaseStatus();
  const [mode, setMode] = useState<Mode>('experiments');
  const [selectedId, setSelectedId] = useState(EXPERIMENTS[0]?.id ?? '');
  const [stage, setStage] = useState(0);

  const pool = mode === 'interview' ? INTERVIEW_EXPERIMENTS : EXPERIMENTS;
  const experiment = pick(pool, selectedId);
  const controller = useExperiment(experiment);
  const connected = statuses[experiment.engine] === 'up';
  const highlight = mode === 'interview' ? (interviewStages(experiment, null)[stage]?.step ?? null) : null;

  const select = (id: string) => {
    setSelectedId(id);
    setStage(0);
  };

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-7xl space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented<Mode>
            label="Demo Lab view"
            options={[
              { value: 'experiments', label: 'Experiments' },
              { value: 'interview', label: 'Interview demo' },
              { value: 'scenarios', label: 'Scenario library' },
            ]}
            value={mode}
            onChange={setMode}
          />
          <p className="text-xs text-faint">
            {mode === 'experiments' && 'Guided experiments: measure, create an index with confirmation, measure again, compare, reset.'}
            {mode === 'interview' && 'A five-minute walk through one experiment, with a timer and talking points.'}
            {mode === 'scenarios' && 'Every prepared query of the demo dataset, to analyze or benchmark freely.'}
          </p>
        </div>

        {mode === 'scenarios' ? (
          <ScenarioLibrary />
        ) : (
          <div className="grid gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
            <div className="space-y-3 xl:sticky xl:top-0 xl:max-h-[calc(100vh-7.5rem)] xl:self-start xl:overflow-auto">
              {mode === 'interview' ? (
                <InterviewDemo
                  experiments={INTERVIEW_EXPERIMENTS}
                  experiment={experiment}
                  onSelect={select}
                  state={controller.state}
                  connected={connected}
                  stage={stage}
                  onStage={setStage}
                />
              ) : (
                <ExperimentList experiments={pool} selectedId={experiment.id} onSelect={select} />
              )}
            </div>
            <div className="min-w-0 space-y-3">
              <header>
                <p className="text-xs text-faint">
                  Experiment {EXPERIMENTS.indexOf(experiment) + 1} of {EXPERIMENTS.length}, {ENGINE_NAMES[experiment.engine]}
                </p>
                <h2 className="text-lg font-semibold">{experiment.title}</h2>
              </header>
              <ExperimentRunner key={experiment.id} experiment={experiment} controller={controller} highlight={highlight} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function pick(pool: LabExperiment[], id: string): LabExperiment {
  const found = pool.find((experiment) => experiment.id === id) ?? pool[0];
  if (!found) throw new Error('The Demo Lab has no experiments.');
  return found;
}

function ExperimentList({ experiments, selectedId, onSelect }: { experiments: LabExperiment[]; selectedId: string; onSelect: (id: string) => void }) {
  const statuses = useDatabaseStatus();
  return (
    <nav aria-label="Experiments" className="rounded border border-line bg-panel">
      <ol className="divide-y divide-line">
        {experiments.map((experiment) => (
          <li key={experiment.id}>
            <button
              type="button"
              aria-current={experiment.id === selectedId ? 'true' : undefined}
              onClick={() => onSelect(experiment.id)}
              className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2.5 text-left hover:bg-raised aria-[current=true]:bg-raised"
            >
              <span className="mt-0.5 w-4 shrink-0 text-faint tabular-nums">{EXPERIMENTS.indexOf(experiment) + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{experiment.title}</span>
                <span className="flex items-center gap-1.5 text-xs text-muted">
                  <StatusDot status={statuses[experiment.engine]} />
                  {ENGINE_NAMES[experiment.engine]}, {experiment.concept}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
