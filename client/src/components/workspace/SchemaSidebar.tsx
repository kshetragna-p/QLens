import { useSchema } from '../../hooks/useSchema';
import type { DatabaseEngine } from '../../types/engine';
import { firstRowsQuery } from '../../utils/examples';
import { ENGINE_NAMES } from '../../utils/format';
import { SchemaExplorer } from '../workbench/SchemaExplorer';

export function SchemaSidebar({ engine, onQuery }: { engine: DatabaseEngine; onQuery: (text: string) => void }) {
  const { state, reload, countExactly } = useSchema(engine);
  return (
    <aside aria-label={`${ENGINE_NAMES[engine]} schema`} className="h-full overflow-auto bg-panel px-3 py-2">
      <SchemaExplorer key={engine} state={state} onReload={reload} onCountExactly={countExactly} onSelect={(name) => onQuery(firstRowsQuery(engine, name))} />
    </aside>
  );
}
