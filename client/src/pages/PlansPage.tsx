import { ScanSearch, Waypoints } from 'lucide-react';
import PlanPanel from '../components/plans/PlanPanel';
import { QueryStrip } from '../components/workspace/QueryStrip';
import { useWorkspace } from '../state/workspace';

/** The workspace query's plan with room to read it: the tree, the selected step and its numbers. */
export default function PlansPage() {
  const workspace = useWorkspace();
  const { engine, work } = workspace;
  const outcome = work.plans[work.planMode];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <QueryStrip engine={engine} query={work.draft}>
        <button
          type="button"
          className="button"
          disabled={work.plans.estimated.phase === 'running'}
          onClick={() => void workspace.explain(work.draft, 'estimated', { showTab: false })}
        >
          <Waypoints size={14} aria-hidden="true" />
          Explain
        </button>
        <button type="button" className="button-primary" disabled={work.advice.phase === 'running'} onClick={() => void workspace.analyze(work.draft)}>
          <ScanSearch size={14} aria-hidden="true" />
          Analyze
        </button>
      </QueryStrip>
      <div className="min-h-0 flex-1">
        <PlanPanel
          key={engine}
          engine={engine}
          mode={work.planMode}
          outcome={outcome}
          stale={work.planTexts[work.planMode] !== work.draft}
          onModeChange={(mode) => {
            const kept = work.plans[mode].phase !== 'idle' && work.planTexts[mode] === work.draft;
            if (kept) workspace.setPlanMode(mode);
            else void workspace.explain(work.draft, mode, { showTab: false });
          }}
          onExplainAgain={() => void workspace.explain(work.draft, work.planMode, { showTab: false })}
          focusNodeId={work.focusNodeId}
        />
      </div>
    </div>
  );
}
