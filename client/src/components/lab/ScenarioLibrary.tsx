import { Gauge, ScanSearch, SquareTerminal } from 'lucide-react';
import { navigate } from '../../app/sections';
import { StatusDot } from '../ui/States';
import { useDatabaseStatus } from '../../state/health';
import { useWorkspace } from '../../state/workspace';
import type { DatabaseEngine } from '../../types/engine';
import { EXAMPLES } from '../../utils/examples';
import { ENGINE_NAMES } from '../../utils/format';
import type { Scenario } from '../../../../database/scenario';

const ENGINES: DatabaseEngine[] = ['postgres', 'mongodb'];

/**
 * Every prepared problem of the demo dataset. The same definitions drive the integration tests,
 * which check on a real server that each plan changes as described.
 */
export function ScenarioLibrary() {
  const workspace = useWorkspace();
  const statuses = useDatabaseStatus();

  return (
    <div>
      <div className="space-y-6">
        <section aria-labelledby="lab-steps" className="rounded border border-line bg-panel p-4">
          <h2 id="lab-steps" className="mb-2 font-medium">
            Working through a scenario
          </h2>
          <ol className="grid gap-3 text-muted sm:grid-cols-3">
            <li>
              <span className="text-ink">1. Analyze.</span> The query runs once with measurement. The plan shows the scan or sort the scenario describes, and
              the advisor says which index would avoid it.
            </li>
            <li>
              <span className="text-ink">2. Benchmark the original.</span> Run the baseline in Benchmarks, so there is a measured &ldquo;before&rdquo;.
            </li>
            <li>
              <span className="text-ink">3. Create the index and compare.</span> Create it from the recommendation, run the after benchmark, and read the
              comparison. Drop the index again in Index Advisor.
            </li>
          </ol>
        </section>

        {ENGINES.map((engine) => {
          const status = statuses[engine];
          return (
            <section key={engine} aria-labelledby={`lab-${engine}`}>
              <div className="mb-2 flex items-center gap-2">
                <StatusDot status={status} />
                <h2 id={`lab-${engine}`} className="font-medium">
                  {ENGINE_NAMES[engine]}
                </h2>
                <span className="text-xs text-faint">
                  {EXAMPLES[engine].length} scenarios
                  {status === 'down' && '. Not connected: the queries can be read and opened, but not run.'}
                </span>
              </div>
              <ul className="divide-y divide-line rounded border border-line">
                {EXAMPLES[engine].map((scenario) => (
                  <ScenarioRow
                    key={scenario.id}
                    engine={engine}
                    scenario={scenario}
                    connected={status === 'up'}
                    onOpen={() => {
                      workspace.openQuery(engine, scenario.query);
                      navigate('workspace');
                    }}
                    onAnalyze={() => {
                      workspace.openQuery(engine, scenario.query);
                      void workspace.analyze(scenario.query, 'actual', engine);
                      workspace.setOutputTab('plan');
                      navigate('workspace');
                    }}
                    onBenchmark={() => {
                      workspace.openQuery(engine, scenario.query);
                      navigate('benchmarks');
                    }}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** What the scenario's own plan check says an index does. */
function verdict({ index, before, after }: Scenario): string {
  if (!index) return 'No index helps';
  const unchanged = after?.every((text) => before.includes(text)) ?? false;
  return unchanged ? 'An index changes nothing' : 'An index helps';
}

interface ScenarioRowProps {
  engine: DatabaseEngine;
  scenario: Scenario;
  connected: boolean;
  onOpen: () => void;
  onAnalyze: () => void;
  onBenchmark: () => void;
}

function ScenarioRow({ engine, scenario, connected, onOpen, onAnalyze, onBenchmark }: ScenarioRowProps) {
  return (
    <li className="bg-panel">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2.5 hover:bg-raised">
          <svg viewBox="0 0 10 10" aria-hidden="true" className="size-2.5 shrink-0 text-muted group-open:rotate-90">
            <path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{scenario.title}</span>
            <span className="block truncate text-muted">{scenario.problem}</span>
          </span>
          <span className="shrink-0 text-xs text-faint">{verdict(scenario)}</span>
        </summary>
        <div className="grid gap-4 border-t border-line px-3 py-3 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-w-0 space-y-3">
            <pre className="overflow-x-auto rounded border border-line bg-page p-2.5 font-mono text-xs whitespace-pre-wrap">{scenario.query}</pre>
            {scenario.index && (
              <div>
                <p className="eyebrow mb-1">The index this scenario documents</p>
                <pre className="overflow-x-auto font-mono text-xs whitespace-pre-wrap text-muted">{scenario.index}</pre>
              </div>
            )}
          </div>
          <div className="space-y-3">
            <dl className="space-y-2">
              <div>
                <dt className="eyebrow">The plan shows, after seeding</dt>
                <dd className="font-mono text-xs">{scenario.before.join(', ')}</dd>
              </div>
              {scenario.after && (
                <div>
                  <dt className="eyebrow">With the index</dt>
                  <dd className="font-mono text-xs">{scenario.after.join(', ')}</dd>
                </div>
              )}
            </dl>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="button-primary"
                disabled={!connected}
                onClick={onAnalyze}
                title={connected ? undefined : `${ENGINE_NAMES[engine]} is not connected`}
              >
                <ScanSearch size={14} aria-hidden="true" />
                Analyze
              </button>
              <button type="button" className="button" onClick={onOpen}>
                <SquareTerminal size={14} aria-hidden="true" />
                Open
              </button>
              <button
                type="button"
                className="button"
                disabled={!connected}
                onClick={onBenchmark}
                title={connected ? undefined : `${ENGINE_NAMES[engine]} is not connected`}
              >
                <Gauge size={14} aria-hidden="true" />
                Benchmark
              </button>
            </div>
          </div>
        </div>
      </details>
    </li>
  );
}
