import { useEffect, useState } from 'react';
import { ApiError, fetchIndexOverview, type IndexChangeRequest } from '../../api/databases';
import type { AdviceResult, IndexChange, IndexOverview } from '../../types/advisor';
import type { DatabaseEngine } from '../../types/engine';
import type { PlanMode } from '../../types/plan';
import { ENGINE_NAMES } from '../../utils/format';
import { QueryFailure } from '../workbench/ResultPanel';
import { ConfirmChangeDialog } from './ConfirmChangeDialog';
import { IndexControls } from './IndexControls';
import { RecommendationCard } from './RecommendationCard';
import { Segmented } from '../ui/Segmented';

export type AdviceOutcome =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'done'; result: AdviceResult }
  | { phase: 'failed'; error: ApiError };

interface AdvisorPanelProps {
  engine: DatabaseEngine;
  mode: PlanMode;
  outcome: AdviceOutcome;
  stale: boolean;
  onModeChange: (mode: PlanMode) => void;
  onAdviseAgain: () => void;
  onShowNode: (nodeId: string) => void;
  /** Called after an index was created or dropped. */
  onChanged?: () => void;
}

const MODE_TEXT: Record<PlanMode, string> = {
  actual: 'Runs the query once, then applies the rules to the measured plan.',
  estimated: 'Applies the rules to the estimated plan. Nothing runs, but the evidence is weaker.',
};

export function AdvisorPanel({
  engine,
  mode,
  outcome,
  stale,
  onModeChange,
  onAdviseAgain,
  onShowNode,
  onChanged,
}: AdvisorPanelProps) {
  const [overview, setOverview] = useState<IndexOverview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [request, setRequest] = useState<{ id: number; change: IndexChangeRequest } | null>(null);
  const [lastChange, setLastChange] = useState<IndexChange | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchIndexOverview(engine, controller.signal).then(
      (result) => {
        setOverview(result);
        setOverviewError(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setOverviewError(error instanceof ApiError ? error.message : String(error));
      },
    );
    return () => controller.abort();
  }, [engine, version]);

  const controlsEnabled = overview?.controlsEnabled === true;

  return (
    <div className="h-full overflow-auto">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-3 py-1.5">
        <Segmented
          label="Plan to advise on"
          value={mode}
          onChange={onModeChange}
          options={[
            { value: 'actual', label: 'Actual' },
            { value: 'estimated', label: 'Estimated' },
          ]}
        />
        <p className="min-w-0 text-xs text-muted">{MODE_TEXT[mode]}</p>
      </div>

      {stale && outcome.phase === 'done' && (
        <p className="border-b border-line px-4 py-1.5 text-sm">
          The query has changed since this advice.{' '}
          <button type="button" className="link" onClick={onAdviseAgain}>
            Suggest indexes for the new query
          </button>
        </p>
      )}

      {lastChange && (
        <p role="status" className="border-b border-line px-4 py-1.5 text-sm">
          {lastChange.action === 'create' ? 'Created' : 'Dropped'}{' '}
          <code className="font-mono">{lastChange.indexName}</code>.{' '}
          <button
            type="button"
            className="link"
            onClick={() => {
              setLastChange(null);
              onAdviseAgain();
            }}
          >
            Suggest again to see the new plan
          </button>
        </p>
      )}

      <div className="mx-auto max-w-4xl space-y-6 px-4 py-4">
        <AdviceBody
          engine={engine}
          outcome={outcome}
          controlsEnabled={controlsEnabled}
          onCreate={(target, columns) => setRequest({ id: Date.now(), change: { action: 'create', target, columns } })}
          onShowNode={onShowNode}
        />

        <section aria-labelledby="index-controls-title" className="border-t border-line pt-4">
          <h3 id="index-controls-title" className="mb-2 font-semibold">
            Index controls for the {ENGINE_NAMES[engine]} demo dataset
          </h3>
          <IndexControls
            overview={overview}
            error={overviewError}
            onDrop={(target, indexName) =>
              setRequest({ id: Date.now(), change: { action: 'drop', target, indexName } })
            }
          />
        </section>
      </div>

      <ConfirmChangeDialog
        key={request?.id ?? 0}
        engine={engine}
        request={request?.change ?? null}
        onClose={() => setRequest(null)}
        onDone={(change) => {
          onChanged?.();
          setRequest(null);
          setLastChange(change);
          setVersion((current) => current + 1);
        }}
      />
    </div>
  );
}

function AdviceBody({
  engine,
  outcome,
  controlsEnabled,
  onCreate,
  onShowNode,
}: {
  engine: DatabaseEngine;
  outcome: AdviceOutcome;
  controlsEnabled: boolean;
  onCreate: (target: string, columns: AdviceResult['recommendations'][number]['spec']['columns']) => void;
  onShowNode: (nodeId: string) => void;
}) {
  switch (outcome.phase) {
    case 'idle':
      return (
        <p className="text-muted">
          Choose Analyze. QLens explains the query, measured unless Estimated is chosen, then checks the plan against fixed
          rules: scans that discard most rows, sorts a LIMIT could avoid, and joins that read a whole table.
        </p>
      );
    case 'running':
      return <p className="text-muted">Explaining the query on {ENGINE_NAMES[engine]} and applying the rules</p>;
    case 'failed':
      return <QueryFailure error={outcome.error} />;
    case 'done': {
      const { recommendations, notes } = outcome.result;
      return (
        <>
          <p role="status" className="font-semibold">
            {recommendations.length === 0
              ? 'No index recommended for this query.'
              : `${recommendations.length} ${recommendations.length === 1 ? 'index' : 'indexes'} recommended.`}
          </p>
          {recommendations.map((recommendation) => (
            <RecommendationCard
              key={recommendation.id}
              recommendation={recommendation}
              onCreate={controlsEnabled ? () => onCreate(recommendation.target, recommendation.spec.columns) : null}
              onShowNode={onShowNode}
            />
          ))}
          {notes.length > 0 && (
            <section aria-labelledby="advisor-notes-title">
              <h3 id="advisor-notes-title" className="mb-2 font-semibold">
                Looked at, and not recommended
              </h3>
              <ul className="space-y-3 text-sm">
                {notes.map((note) => (
                  <li key={`${note.ruleId}-${note.target ?? ''}`} className="border-l-4 border-line pl-3">
                    <p className="font-semibold">{note.title}</p>
                    <p className="text-muted">{note.detail}</p>
                    <p className="text-muted">
                      <code className="font-mono">{note.ruleId}</code>
                      {note.nodeId && (
                        <>
                          {' '}
                          <button type="button" className="link" onClick={() => onShowNode(note.nodeId ?? '')}>
                            Show in plan
                          </button>
                        </>
                      )}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      );
    }
  }
}
