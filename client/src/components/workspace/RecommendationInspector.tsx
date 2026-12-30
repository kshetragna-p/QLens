import { KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchIndexOverview, type IndexChangeRequest } from '../../api/databases';
import { navigate } from '../../app/sections';
import type { IndexChange } from '../../types/advisor';
import type { DatabaseEngine } from '../../types/engine';
import { ENGINE_NAMES } from '../../utils/format';
import type { AdviceOutcome } from '../advisor/AdvisorPanel';
import { ConfirmChangeDialog } from '../advisor/ConfirmChangeDialog';
import { RecommendationCard } from '../advisor/RecommendationCard';
import { EmptyState, Loading, PanelHeader } from '../ui/States';
import { QueryFailure } from '../workbench/ResultPanel';

interface RecommendationInspectorProps {
  engine: DatabaseEngine;
  outcome: AdviceOutcome;
  /** The editor's text differs from the analyzed one. */
  stale: boolean;
  onAnalyze: () => void;
  onShowNode: (nodeId: string) => void;
  onChanged: () => void;
}

/** The advisor's findings for the last analyzed query, beside the editor. */
export function RecommendationInspector({ engine, outcome, stale, onAnalyze, onShowNode, onChanged }: RecommendationInspectorProps) {
  const [controlsEnabled, setControlsEnabled] = useState(false);
  const [request, setRequest] = useState<{ id: number; change: IndexChangeRequest } | null>(null);
  const [lastChange, setLastChange] = useState<IndexChange | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchIndexOverview(engine, controller.signal).then(
      (overview) => setControlsEnabled(overview.controlsEnabled),
      () => !controller.signal.aborted && setControlsEnabled(false),
    );
    return () => controller.abort();
  }, [engine, lastChange]);

  return (
    <aside aria-labelledby="inspector-title" className="flex h-full min-h-0 flex-col bg-panel">
      <PanelHeader title="Recommendations" id="inspector-title">
        <button type="button" className="link text-xs" onClick={() => navigate('advisor')}>
          Open in Index Advisor
        </button>
      </PanelHeader>
      {stale && outcome.phase === 'done' && (
        <p className="border-b border-line px-3 py-1.5 text-xs text-warn">
          The query changed since this analysis.{' '}
          <button type="button" className="link" onClick={onAnalyze}>
            Analyze again
          </button>
        </p>
      )}
      {lastChange && (
        <p role="status" className="border-b border-line px-3 py-1.5 text-xs">
          Created <code className="font-mono">{lastChange.indexName}</code>.{' '}
          <button
            type="button"
            className="link"
            onClick={() => {
              setLastChange(null);
              onAnalyze();
            }}
          >
            Analyze again to see the new plan
          </button>
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <Body
          engine={engine}
          outcome={outcome}
          controlsEnabled={controlsEnabled}
          onAnalyze={onAnalyze}
          onShowNode={onShowNode}
          onCreate={(change) => setRequest({ id: Date.now(), change })}
        />
      </div>
      <ConfirmChangeDialog
        key={request?.id ?? 0}
        engine={engine}
        request={request?.change ?? null}
        onClose={() => setRequest(null)}
        onDone={(change) => {
          setRequest(null);
          setLastChange(change);
          onChanged();
        }}
      />
    </aside>
  );
}

function Body({
  engine,
  outcome,
  controlsEnabled,
  onAnalyze,
  onShowNode,
  onCreate,
}: {
  engine: DatabaseEngine;
  outcome: AdviceOutcome;
  controlsEnabled: boolean;
  onAnalyze: () => void;
  onShowNode: (nodeId: string) => void;
  onCreate: (change: IndexChangeRequest) => void;
}) {
  switch (outcome.phase) {
    case 'idle':
      return (
        <EmptyState icon={<KeyRound size={22} />} title="Nothing analyzed yet">
          <p>Analyze runs the query once with measurement and checks its plan against the index rules.</p>
          <button type="button" className="button mt-3" onClick={onAnalyze}>
            Analyze query
          </button>
        </EmptyState>
      );
    case 'running':
      return <Loading>Measuring the plan on {ENGINE_NAMES[engine]}</Loading>;
    case 'failed':
      return <QueryFailure error={outcome.error} />;
    case 'done': {
      const { recommendations, notes } = outcome.result;
      return (
        <div className="space-y-3 p-3">
          <p role="status" className="font-medium">
            {recommendations.length === 0
              ? 'No index recommended.'
              : `${recommendations.length} ${recommendations.length === 1 ? 'index' : 'indexes'} recommended.`}
          </p>
          {recommendations.map((recommendation) => (
            <RecommendationCard
              key={recommendation.id}
              compact
              recommendation={recommendation}
              onCreate={controlsEnabled ? () => onCreate({ action: 'create', target: recommendation.target, columns: recommendation.spec.columns }) : null}
              onShowNode={onShowNode}
            />
          ))}
          {notes.length > 0 && (
            <section aria-label="Looked at, and not recommended">
              <h3 className="eyebrow mb-1.5">Looked at, and not recommended</h3>
              <ul className="space-y-2">
                {notes.map((note) => (
                  <li key={`${note.ruleId}-${note.target ?? ''}`} className="border-l-2 border-line-strong pl-2.5">
                    <p>{note.title}</p>
                    <p className="text-muted">{note.detail}</p>
                    {note.nodeId && (
                      <button type="button" className="link text-xs" onClick={() => onShowNode(note.nodeId ?? '')}>
                        Show in plan
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      );
    }
  }
}
