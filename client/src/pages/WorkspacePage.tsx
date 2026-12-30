import { AlignLeft, Bookmark, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Play, ScanSearch, Waypoints } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { Group, Panel, Separator, useDefaultLayout, usePanelRef } from 'react-resizable-panels';
import { SaveQueryDialog } from '../components/history/SaveQueryDialog';
import { ProfileTab } from '../components/workspace/ProfileTab';
import { RawTab } from '../components/workspace/RawTab';
import { RecommendationInspector } from '../components/workspace/RecommendationInspector';
import { ResultsTab } from '../components/workspace/ResultsTab';
import { SchemaSidebar } from '../components/workspace/SchemaSidebar';
import { CopyButton } from '../components/ui/CopyButton';
import { Loading } from '../components/ui/States';
import { Tabs } from '../components/ui/Tabs';
import { Tooltip } from '../components/ui/Tooltip';
import { QueryEditor } from '../components/workbench/QueryEditor';
import type { QueryOutcome } from '../components/workbench/ResultPanel';
import type { PlanOutcome } from '../components/plans/PlanPanel';
import { useSettings } from '../state/settings';
import { useWorkspace, type OutputTab } from '../state/workspace';
import type { DatabaseEngine } from '../types/engine';
import { formatCount } from '../utils/format';
import { formatQuery } from '../utils/format-query';

const PlanPanel = lazy(() => import('../components/plans/PlanPanel'));

const ROW_LIMITS = [100, 500, 1000] as const;

export default function WorkspacePage() {
  const workspace = useWorkspace();
  const { engine, work, outputTab, setOutputTab } = workspace;
  const { settings, update } = useSettings();
  const [formatMessage, setFormatMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState<{ engine: DatabaseEngine; text: string } | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const schemaPanel = usePanelRef();
  const inspectorPanel = usePanelRef();
  const [schemaOpen, setSchemaOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const outer = useDefaultLayout({ id: 'qlens-workspace-columns', storage: localStorage });
  const inner = useDefaultLayout({ id: 'qlens-workspace-rows', storage: localStorage });

  const draft = work.draft;
  const plan = work.plans[work.planMode];
  const measured = work.plans.actual.phase !== 'idle' ? work.plans.actual : work.plans.estimated;
  const running = work.result.phase === 'running';
  const analyzing = work.advice.phase === 'running';

  const run = (text = draft) => void workspace.run(text);
  const analyze = (text = draft) => {
    // The plan is the first thing to read after an analysis; the advice is beside it.
    setOutputTab('plan');
    void workspace.analyze(text);
  };
  const explain = () => void workspace.explain(draft, settings.explainMode);
  function format(text = draft) {
    const outcome = formatQuery(engine, text);
    if (outcome.ok) {
      workspace.setDraft(outcome.text);
      setFormatMessage(null);
    } else {
      setFormatMessage(outcome.message);
    }
  }
  function showNode(nodeId: string) {
    workspace.focusNode(nodeId);
    setOutputTab('plan');
  }

  const toggle = (panel: typeof schemaPanel, open: boolean) => (open ? panel.current?.collapse() : panel.current?.expand());

  // The error mark in the editor belongs to whichever output is shown.
  const failure: QueryOutcome | PlanOutcome = outputTab === 'results' ? work.result : outputTab === 'plan' || outputTab === 'profile' ? plan : { phase: 'idle' };
  const mark = draft === work.submitted && failure.phase === 'failed' && failure.error.database?.position ? { message: failure.error.message, position: failure.error.database.position } : undefined;

  const resultBadge = work.result.phase === 'done' ? formatCount(work.result.result.rowCount) : undefined;
  const signalBadge =
    plan.phase === 'done' && plan.result.plan.diagnostics.some(({ severity }) => severity === 'warning')
      ? `${plan.result.plan.diagnostics.filter(({ severity }) => severity === 'warning').length} signals`
      : undefined;

  return (
    <>
      <Group orientation="horizontal" id="qlens-workspace-columns" defaultLayout={outer.defaultLayout} onLayoutChanged={outer.onLayoutChanged} className="h-full">
        <Panel id="schema" panelRef={schemaPanel} defaultSize="19%" minSize="160px" maxSize="35%" collapsible collapsedSize="0px" onResize={(size) => setSchemaOpen(size.inPixels > 0)}>
          <SchemaSidebar engine={engine} onQuery={(text) => workspace.setDraft(text)} />
        </Panel>
        <Separator className="resize-handle" />
        <Panel id="center" minSize="380px">
          <Group orientation="vertical" id="qlens-workspace-rows" defaultLayout={inner.defaultLayout} onLayoutChanged={inner.onLayoutChanged} className="h-full">
            <Panel id="editor" defaultSize="42%" minSize="120px">
              <section aria-label="Query editor" className="flex h-full min-h-0 flex-col">
                <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-line bg-panel px-2">
                  <Tooltip label={schemaOpen ? 'Hide the schema' : 'Show the schema'}>
                    <button type="button" className="icon-button" aria-label={schemaOpen ? 'Hide the schema' : 'Show the schema'} onClick={() => toggle(schemaPanel, schemaOpen)}>
                      {schemaOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
                    </button>
                  </Tooltip>
                  <Tooltip label="Run the query" shortcut="Ctrl+Enter">
                    <button type="button" className="button-primary" onClick={() => run()} disabled={running} aria-busy={running}>
                      <Play size={14} aria-hidden="true" />
                      {running ? 'Running' : 'Run'}
                    </button>
                  </Tooltip>
                  <Tooltip label="Run once with measurement, then profile and advise" shortcut="Ctrl+Shift+Enter">
                    <button type="button" className="button" onClick={() => analyze()} disabled={analyzing} aria-busy={analyzing}>
                      <ScanSearch size={14} aria-hidden="true" />
                      {analyzing ? 'Analyzing' : 'Analyze'}
                    </button>
                  </Tooltip>
                  <Tooltip label={settings.explainMode === 'estimated' ? 'The plan the database would choose, without running the query' : 'Run the query with measurement and show its plan'}>
                    <button type="button" className="button" onClick={explain} disabled={work.plans[settings.explainMode].phase === 'running'}>
                      <Waypoints size={14} aria-hidden="true" />
                      Explain
                    </button>
                  </Tooltip>
                  <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />
                  <Tooltip label="Format the query" shortcut="Shift+Alt+F">
                    <button type="button" className="icon-button" aria-label="Format the query" onClick={() => format()}>
                      <AlignLeft size={16} />
                    </button>
                  </Tooltip>
                  <CopyButton text={draft} label="Copy the query" disabled={draft === ''} />
                  <Tooltip label="Save the query under a name">
                    <button type="button" className="icon-button" aria-label="Save the query" disabled={draft.trim() === ''} onClick={() => setSaving({ engine, text: draft })}>
                      <Bookmark size={16} />
                    </button>
                  </Tooltip>
                  {savedMessage && (
                    <span role="status" className="text-xs text-up">
                      {savedMessage}
                    </span>
                  )}
                  <label className="ml-auto flex items-center gap-1.5 text-muted max-xl:hidden">
                    Limit
                    <select className="field" value={settings.maxRows} onChange={(event) => update({ maxRows: Number(event.target.value) as 100 | 500 | 1000 })}>
                      {ROW_LIMITS.map((limit) => (
                        <option key={limit} value={limit}>
                          {limit} {engine === 'postgres' ? 'rows' : 'documents'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Tooltip label={inspectorOpen ? 'Hide recommendations' : 'Show recommendations'}>
                    <button
                      type="button"
                      className="icon-button xl:ml-0 max-xl:ml-auto"
                      aria-label={inspectorOpen ? 'Hide recommendations' : 'Show recommendations'}
                      onClick={() => toggle(inspectorPanel, inspectorOpen)}
                    >
                      {inspectorOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
                    </button>
                  </Tooltip>
                </div>
                {formatMessage && (
                  <p role="alert" className="border-b border-line bg-panel px-3 py-1 text-xs text-down">
                    {formatMessage}
                  </p>
                )}
                <div className="min-h-0 flex-1">
                  <QueryEditor
                    engine={engine}
                    value={draft}
                    onChange={(text) => workspace.setDraft(text)}
                    onRun={run}
                    onAnalyze={analyze}
                    onFormat={format}
                    fontSize={settings.editorFontSize}
                    wordWrap={settings.editorWordWrap}
                    error={mark}
                  />
                </div>
              </section>
            </Panel>
            <Separator className="resize-handle" />
            <Panel id="output" minSize="140px">
              <section aria-label="Output" className="flex h-full min-h-0 flex-col">
                <div className="flex shrink-0 items-end border-b border-line bg-panel px-2">
                  <Tabs<OutputTab>
                    label="Output"
                    idPrefix="output"
                    value={outputTab}
                    onChange={setOutputTab}
                    items={[
                      { id: 'results', label: 'Results', badge: resultBadge },
                      { id: 'plan', label: 'Execution plan', badge: signalBadge },
                      { id: 'profile', label: 'Profile' },
                      { id: 'raw', label: 'Raw response' },
                    ]}
                  />
                </div>
                <div id="output-panel" role="tabpanel" aria-labelledby={`output-tab-${outputTab}`} className="min-h-0 flex-1">
                  {outputTab === 'results' && <ResultsTab outcome={work.result} />}
                  {outputTab === 'plan' && (
                    <Suspense fallback={<Loading>Loading the plan view</Loading>}>
                      <PlanPanel
                        key={engine}
                        engine={engine}
                        mode={work.planMode}
                        outcome={plan}
                        stale={work.planTexts[work.planMode] !== draft}
                        onModeChange={(mode) => {
                          const kept = work.plans[mode].phase !== 'idle' && work.planTexts[mode] === draft;
                          if (kept) workspace.setPlanMode(mode);
                          else void workspace.explain(draft, mode);
                        }}
                        onExplainAgain={() => void workspace.explain(draft, work.planMode)}
                        focusNodeId={work.focusNodeId}
                      />
                    </Suspense>
                  )}
                  {outputTab === 'profile' && <ProfileTab engine={engine} outcome={measured} onShowNode={showNode} onAnalyze={() => analyze()} />}
                  {outputTab === 'raw' && <RawTab raw={work.raw} />}
                </div>
              </section>
            </Panel>
          </Group>
        </Panel>
        <Separator className="resize-handle" />
        <Panel id="inspector" panelRef={inspectorPanel} defaultSize="25%" minSize="260px" maxSize="45%" collapsible collapsedSize="0px" onResize={(size) => setInspectorOpen(size.inPixels > 0)}>
          <RecommendationInspector
            engine={engine}
            outcome={work.advice}
            stale={work.adviceText !== draft}
            onAnalyze={() => analyze()}
            onShowNode={showNode}
            onChanged={workspace.touched}
          />
        </Panel>
      </Group>
      <SaveQueryDialog
        query={saving}
        onClose={() => setSaving(null)}
        onSaved={(saved) => {
          setSaving(null);
          setSavedMessage(`Saved as "${saved.name}"`);
          setTimeout(() => setSavedMessage(null), 4000);
        }}
      />
    </>
  );
}
