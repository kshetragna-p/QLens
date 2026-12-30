import { ScanSearch } from 'lucide-react';
import { navigate } from '../app/sections';
import { AdvisorPanel } from '../components/advisor/AdvisorPanel';
import { QueryStrip } from '../components/workspace/QueryStrip';
import { useWorkspace } from '../state/workspace';

export default function AdvisorPage() {
  const workspace = useWorkspace();
  const { engine, work } = workspace;
  const mode = work.advice.phase === 'done' ? work.advice.result.mode : 'actual';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <QueryStrip engine={engine} query={work.draft}>
        <button type="button" className="button-primary" disabled={work.advice.phase === 'running'} onClick={() => void workspace.analyze(work.draft, mode)}>
          <ScanSearch size={14} aria-hidden="true" />
          Analyze
        </button>
      </QueryStrip>
      <div className="min-h-0 flex-1">
        <AdvisorPanel
          key={engine}
          engine={engine}
          mode={mode}
          outcome={work.advice}
          stale={work.advice.phase === 'done' && work.adviceText !== work.draft}
          onModeChange={(next) => void workspace.analyze(work.draft, next)}
          onAdviseAgain={() => void workspace.analyze(work.draft, mode)}
          onShowNode={(nodeId) => {
            workspace.focusNode(nodeId);
            navigate('plans');
          }}
          onChanged={workspace.touched}
        />
      </div>
    </div>
  );
}
