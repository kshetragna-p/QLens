import {
  Activity,
  Database,
  FlaskConical,
  Gauge,
  KeyRound,
  LayoutDashboard,
  RotateCcwClock,
  Settings,
  SquareTerminal,
  Waypoints,
  type LucideIcon,
} from 'lucide-react';
import { useSyncExternalStore } from 'react';

export type SectionId = 'overview' | 'workspace' | 'plans' | 'advisor' | 'benchmarks' | 'monitoring' | 'schema' | 'history' | 'lab' | 'settings';

export interface Section {
  id: SectionId;
  label: string;
  icon: LucideIcon;
  /** One line under the title, saying what the page is for. */
  summary: string;
}

/** In navigation order. Alt+1 to Alt+9, then Alt+0, open them. */
export const SECTIONS: Section[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, summary: 'Connections, the loaded dataset and recent activity, as the server reports them.' },
  { id: 'workspace', label: 'Query Workspace', icon: SquareTerminal, summary: 'Write a query, run it, and analyze how the database executes it.' },
  { id: 'plans', label: 'Execution Plans', icon: Waypoints, summary: 'The plan of the workspace query as a tree, with measured costs and warnings.' },
  { id: 'advisor', label: 'Index Advisor', icon: KeyRound, summary: 'Rule-based index recommendations for the workspace query, and the index controls.' },
  { id: 'benchmarks', label: 'Benchmarks', icon: Gauge, summary: 'Measure the workspace query before and after a change, and compare.' },
  { id: 'monitoring', label: 'Monitoring', icon: Activity, summary: 'Live statistics from the database itself: connections, sizes, scans, cache hits and statements.' },
  { id: 'schema', label: 'Schema Explorer', icon: Database, summary: 'Tables, collections, fields, keys and indexes of the demo dataset.' },
  { id: 'history', label: 'Query History', icon: RotateCcwClock, summary: 'Every run, explain, analysis and benchmark, kept by the server, and your saved queries.' },
  { id: 'lab', label: 'Demo Lab', icon: FlaskConical, summary: 'Guided optimization experiments, measured before and after, and a five-minute interview demo.' },
  { id: 'settings', label: 'Settings', icon: Settings, summary: 'Preferences kept in this browser, and the limits the server enforces.' },
];

const DEFAULT: SectionId = 'workspace';

/** Every id has a section, so the lookup cannot miss. */
export function sectionById(id: SectionId): Section {
  return SECTIONS.find((section) => section.id === id) as Section;
}

function read(): SectionId {
  const id = window.location.hash.slice(1);
  return SECTIONS.some((section) => section.id === id) ? (id as SectionId) : DEFAULT;
}

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

/** The open section lives in the URL hash, so Back, reload and bookmarks keep it. */
export function useSection(): SectionId {
  return useSyncExternalStore(subscribe, read);
}

/** The shortcut digit of a section: 1 to 9, then 0 for the tenth. */
export function shortcutDigit(index: number): string {
  return String((index + 1) % 10);
}

export function navigate(section: SectionId): void {
  window.location.hash = section;
}
