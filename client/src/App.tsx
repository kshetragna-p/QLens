import { Keyboard } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { LogoMark } from './app/Logo';
import { navigate, sectionById, SECTIONS, shortcutDigit, useSection, type SectionId } from './app/sections';
import { StatusBar } from './app/StatusBar';
import { Segmented } from './components/ui/Segmented';
import { Loading, StatusDot } from './components/ui/States';
import { Tooltip } from './components/ui/Tooltip';
import { SettingsProvider } from './state/settings';
import { HealthProvider, useDatabaseStatus } from './state/health';
import { useWorkspace, WorkspaceProvider } from './state/workspace';
import type { DatabaseEngine } from './types/engine';
import { ENGINE_NAMES } from './utils/format';

// The editor and React Flow are large, so each section loads when it is first opened.
const WorkspacePage = lazy(() => import('./pages/WorkspacePage'));
const OverviewPage = lazy(() => import('./pages/OverviewPage'));
const PlansPage = lazy(() => import('./pages/PlansPage'));
const AdvisorPage = lazy(() => import('./pages/AdvisorPage'));
const BenchmarksPage = lazy(() => import('./pages/BenchmarksPage'));
const MonitoringPage = lazy(() => import('./pages/MonitoringPage'));
const SchemaPage = lazy(() => import('./pages/SchemaPage'));
const HistoryPage = lazy(() => import('./pages/HistoryPage'));
const DemoLabPage = lazy(() => import('./pages/DemoLabPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));

/** Sections that work on one database, so the header offers the choice. */
const ENGINE_SCOPED = new Set<SectionId>(['workspace', 'plans', 'advisor', 'benchmarks', 'monitoring', 'schema']);

export function App() {
  return (
    <SettingsProvider>
      <HealthProvider>
        <WorkspaceProvider>
          <Shell />
        </WorkspaceProvider>
      </HealthProvider>
    </SettingsProvider>
  );
}

function Shell() {
  const section = useSection();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const current = sectionById(section);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // Alt+1 to Alt+9 and Alt+0 open the sections, even from inside the editor.
      if (event.altKey && !event.ctrlKey && !event.metaKey && /^Digit[0-9]$/.test(event.code)) {
        const digit = Number(event.code.slice(5));
        const target = SECTIONS[digit === 0 ? 9 : digit - 1];
        if (target) {
          event.preventDefault();
          navigate(target.id);
        }
        return;
      }
      const typing = event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable], .monaco-editor');
      if (event.key === '?' && !typing) {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Move focus to the page heading after navigation, so keyboard and screen-reader users land there.
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    heading.current?.focus({ preventScroll: true });
  }, [section]);

  return (
    <div className="grid h-dvh min-h-[560px] grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] text-[13px]">
      <NavRail current={section} />
      <div className="flex min-h-0 min-w-0 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-4 border-b border-line bg-panel px-4">
          <div className="min-w-0 flex-1">
            <h1 ref={heading} tabIndex={-1} className="truncate text-[15px] font-semibold outline-none">
              {current.label}
            </h1>
            <p className="truncate text-xs text-muted max-lg:hidden">{current.summary}</p>
          </div>
          {ENGINE_SCOPED.has(section) && <EngineSwitch />}
          <Tooltip label="Keyboard shortcuts" shortcut="?">
            <button type="button" className="icon-button" aria-label="Keyboard shortcuts" onClick={() => setShortcutsOpen(true)}>
              <Keyboard size={16} />
            </button>
          </Tooltip>
        </header>
        <main className="relative min-h-0 flex-1">
          {/* The workspace stays mounted, so the editor keeps its undo history and scroll position. */}
          <Page active={section === 'workspace'} keepMounted>
            <WorkspacePage />
          </Page>
          <Page active={section === 'overview'}>
            <OverviewPage />
          </Page>
          <Page active={section === 'plans'}>
            <PlansPage />
          </Page>
          <Page active={section === 'advisor'}>
            <AdvisorPage />
          </Page>
          <Page active={section === 'benchmarks'}>
            <BenchmarksPage />
          </Page>
          <Page active={section === 'monitoring'}>
            <MonitoringPage />
          </Page>
          <Page active={section === 'schema'}>
            <SchemaPage />
          </Page>
          <Page active={section === 'history'}>
            <HistoryPage />
          </Page>
          {/* The lab stays mounted, so an interview demo keeps its timer while you look at a plan. */}
          <Page active={section === 'lab'} keepMounted>
            <DemoLabPage />
          </Page>
          <Page active={section === 'settings'}>
            <SettingsPage />
          </Page>
        </main>
      </div>
      <StatusBar />
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}

function Page({ active, keepMounted = false, children }: { active: boolean; keepMounted?: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  if (!active && !(keepMounted && visited)) return null;
  return (
    // overflow-hidden: a visually hidden caption deep in a long page must not make the document scroll.
    <div hidden={!active} className="absolute inset-0 overflow-hidden">
      <Suspense fallback={<Loading>Loading</Loading>}>{children}</Suspense>
    </div>
  );
}

function NavRail({ current }: { current: SectionId }) {
  return (
    <nav aria-label="Sections" className="row-span-1 flex w-14 flex-col border-r border-line bg-panel min-[1180px]:w-52">
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <LogoMark />
        <div className="min-w-0 max-[1179px]:sr-only">
          <p className="text-[15px] leading-tight font-semibold tracking-tight">QLens</p>
        </div>
      </div>
      <p className="px-4 pt-3 pb-2 text-xs leading-snug text-faint max-[1179px]:hidden">
        Understand queries. Identify bottlenecks. Optimize performance.
      </p>
      <ul className="flex flex-col gap-0.5 px-2 pt-1 max-[1179px]:pt-3">
        {SECTIONS.map(({ id, label, icon: Icon }, index) => (
          <li key={id}>
            <a
              href={`#${id}`}
              aria-current={id === current ? 'page' : undefined}
              aria-keyshortcuts={`Alt+${shortcutDigit(index)}`}
              title={`${label} (Alt+${shortcutDigit(index)})`}
              className="flex h-8 items-center gap-2.5 rounded px-2.5 text-muted hover:bg-raised hover:text-ink aria-[current=page]:bg-raised aria-[current=page]:text-ink"
            >
              <Icon size={16} aria-hidden="true" className={id === current ? 'text-brand' : ''} />
              <span className="truncate max-[1179px]:sr-only">{label}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function EngineSwitch() {
  const { engine, setEngine } = useWorkspace();
  const status = useDatabaseStatus();
  const option = (value: DatabaseEngine) => ({
    value,
    label: (
      <>
        <StatusDot status={status[value]} />
        {ENGINE_NAMES[value]}
      </>
    ),
    title: `${ENGINE_NAMES[value]}: ${status[value] === 'up' ? 'connected' : status[value] === 'down' ? 'not connected' : 'checking'}`,
  });
  return <Segmented label="Database" options={[option('postgres'), option('mongodb')]} value={engine} onChange={setEngine} />;
}

const SHORTCUTS: [string, string][] = [
  ['Ctrl+Enter', 'Run the query'],
  ['Ctrl+Shift+Enter', 'Analyze: measured plan, profile and index advice'],
  ['Shift+Alt+F', 'Format the query'],
  ['Alt+1 to Alt+9, Alt+0', 'Open a section, in the order of the sidebar'],
  ['?', 'Show this list'],
  ['Esc', 'Close a dialog'],
];

function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="shortcuts-title"
      className="m-auto w-[26rem] max-w-[calc(100vw-2rem)] rounded-md border border-line-strong bg-panel p-0 text-ink backdrop:bg-black/60"
    >
      <div className="flex h-10 items-center border-b border-line px-4">
        <h2 id="shortcuts-title" className="flex-1 font-medium">
          Keyboard shortcuts
        </h2>
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 p-4">
        {SHORTCUTS.map(([keys, action]) => (
          <div key={keys} className="contents">
            <dt>
              <kbd>{keys}</kbd>
            </dt>
            <dd className="text-muted">{action}</dd>
          </div>
        ))}
      </dl>
      <p className="border-t border-line px-4 py-2 text-xs text-faint">On a Mac, Cmd works in place of Ctrl in the editor.</p>
    </dialog>
  );
}
