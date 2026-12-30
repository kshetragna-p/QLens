import { SquareTerminal } from 'lucide-react';
import type { ReactNode } from 'react';
import { navigate } from '../../app/sections';
import { ENGINE_NAMES } from '../../utils/format';
import type { DatabaseEngine } from '../../types/engine';

/**
 * The workspace query, shown above a section that works on it, with that section's actions.
 * The query itself is edited in the workspace.
 */
export function QueryStrip({ engine, query, children }: { engine: DatabaseEngine; query: string; children?: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-line bg-panel px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="eyebrow">{ENGINE_NAMES[engine]} query from the workspace</p>
        <pre className="mt-0.5 truncate font-mono text-xs text-ink/90" title={query}>
          {query.replace(/\s+/g, ' ').trim() || 'The editor is empty.'}
        </pre>
      </div>
      {children}
      <button type="button" className="button" onClick={() => navigate('workspace')}>
        <SquareTerminal size={14} aria-hidden="true" />
        Edit
      </button>
    </div>
  );
}
