import { Database, RefreshCw, SquareTerminal } from 'lucide-react';
import { useState } from 'react';
import { navigate } from '../app/sections';
import { EmptyState, InlineError, Loading, Metric, PanelHeader } from '../components/ui/States';
import { useSchema } from '../hooks/useSchema';
import { useWorkspace } from '../state/workspace';
import type { MongoCollection, PostgresTable, RowCount } from '../types/schema';
import { firstRowsQuery } from '../utils/examples';
import { ENGINE_NAMES, formatBytes, formatCount } from '../utils/format';

function describeCount({ estimated, exact }: RowCount): { value: string; detail: string } {
  if (exact !== null) return { value: formatCount(exact), detail: 'exact count' };
  if (estimated === null) return { value: '\u2014', detail: 'not analysed yet' };
  return { value: formatCount(estimated), detail: 'estimate from the catalog' };
}

export default function SchemaPage() {
  const { engine, openQuery } = useWorkspace();
  const { state, reload, countExactly } = useSchema(engine);
  const [selected, setSelected] = useState<string | null>(null);

  if (state.phase === 'loading') return <Loading>Reading the {ENGINE_NAMES[engine]} schema</Loading>;
  if (state.phase === 'failed') {
    return (
      <div className="space-y-3 p-4">
        <InlineError>{state.message}</InlineError>
        <button type="button" className="button" onClick={reload}>
          Try again
        </button>
      </div>
    );
  }

  const { schema } = state;
  const names = schema.engine === 'postgres' ? schema.tables.map(({ reference }) => reference) : schema.collections.map(({ name }) => name);
  const current = selected && names.includes(selected) ? selected : names[0];
  const open = (name: string) => {
    openQuery(engine, firstRowsQuery(engine, name));
    navigate('workspace');
  };

  if (names.length === 0) {
    return (
      <EmptyState icon={<Database size={22} />} title={`No ${schema.engine === 'postgres' ? 'tables' : 'collections'} yet`}>
        Run <code className="font-mono">npm run db:seed</code> to load the demo shop, then reload.
      </EmptyState>
    );
  }

  return (
    <div className="grid h-full min-h-0 grid-cols-[16rem_minmax(0,1fr)]">
      <nav aria-label={schema.engine === 'postgres' ? 'Tables' : 'Collections'} className="flex min-h-0 flex-col border-r border-line bg-panel">
        <PanelHeader title={schema.engine === 'postgres' ? 'Tables' : 'Collections'}>
          <button type="button" className="link text-xs" onClick={countExactly}>
            Count exactly
          </button>
          <button type="button" className="icon-button" aria-label="Reload the schema" title="Reload the schema" onClick={reload}>
            <RefreshCw size={14} />
          </button>
        </PanelHeader>
        <ul className="min-h-0 flex-1 overflow-auto p-1.5">
          {(schema.engine === 'postgres' ? schema.tables : schema.collections).map((item) => {
            const name = 'reference' in item ? item.reference : item.name;
            const count = 'rowCount' in item ? item.rowCount : item.documentCount;
            return (
              <li key={name}>
                <button
                  type="button"
                  aria-current={name === current ? 'true' : undefined}
                  onClick={() => setSelected(name)}
                  className="flex h-8 w-full cursor-pointer items-center gap-2 rounded px-2 text-left text-muted hover:bg-raised hover:text-ink aria-[current=true]:bg-raised aria-[current=true]:text-ink"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{name}</span>
                  <span className="text-xs text-faint tabular-nums">{describeCount(count).value}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="min-h-0 overflow-auto">
        {schema.engine === 'postgres'
          ? schema.tables.filter(({ reference }) => reference === current).map((table) => <TableDetail key={table.reference} table={table} onQuery={open} />)
          : schema.collections.filter(({ name }) => name === current).map((collection) => <CollectionDetail key={collection.name} collection={collection} onQuery={open} />)}
      </div>
    </div>
  );
}

const th = 'border-b border-line bg-panel px-3 py-1.5 text-left text-xs font-normal text-muted';
const td = 'border-b border-line px-3 py-1.5 align-top';

function DetailHeader({ name, onQuery, children }: { name: string; onQuery: () => void; children: React.ReactNode }) {
  return (
    <div className="space-y-4 border-b border-line p-4">
      <div className="flex items-center gap-3">
        <h2 className="min-w-0 flex-1 truncate font-mono text-[15px]">{name}</h2>
        <button type="button" className="button" onClick={onQuery}>
          <SquareTerminal size={14} aria-hidden="true" />
          Query in workspace
        </button>
      </div>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">{children}</dl>
    </div>
  );
}

function TableDetail({ table, onQuery }: { table: PostgresTable; onQuery: (name: string) => void }) {
  const count = describeCount(table.rowCount);
  const keyNote = (column: string) => {
    const notes: string[] = [];
    if (table.primaryKey.includes(column)) notes.push('primary key');
    for (const key of table.foreignKeys) {
      const position = key.columns.indexOf(column);
      if (position >= 0) notes.push(`references ${key.referencedTable}.${key.referencedColumns[position]}`);
    }
    return notes.join(', ');
  };

  return (
    <article>
      <DetailHeader name={table.reference} onQuery={() => onQuery(table.reference)}>
        <Metric label="Rows" value={count.value} detail={count.detail} />
        <Metric label="Size with indexes" value={formatBytes(table.totalBytes)} />
        <Metric label="Columns" value={table.columns.length} />
        <Metric label="Indexes" value={table.indexes.length} />
      </DetailHeader>
      <section className="p-4">
        <h3 className="mb-2 font-medium">Columns</h3>
        <table className="w-full">
          <thead>
            <tr>
              <th className={th}>Name</th>
              <th className={th}>Type</th>
              <th className={th}>Null</th>
              <th className={th}>Keys</th>
            </tr>
          </thead>
          <tbody>
            {table.columns.map((column) => (
              <tr key={column.name}>
                <td className={`${td} font-mono text-xs`}>{column.name}</td>
                <td className={`${td} font-mono text-xs text-muted`}>{column.type}</td>
                <td className={`${td} text-muted`}>{column.nullable ? 'yes' : 'no'}</td>
                <td className={`${td} text-muted`}>{keyNote(column.name)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="px-4 pb-4">
        <h3 className="mb-2 font-medium">Indexes</h3>
        <table className="w-full">
          <thead>
            <tr>
              <th className={th}>Name</th>
              <th className={th}>Definition</th>
              <th className={th}>Kind</th>
              <th className={`${th} text-right`}>Size</th>
            </tr>
          </thead>
          <tbody>
            {table.indexes.map((index) => (
              <tr key={index.name}>
                <td className={`${td} font-mono text-xs`}>{index.name}</td>
                <td className={`${td} font-mono text-xs break-all text-muted`}>{index.definition.replace(/^.* USING /, '')}</td>
                <td className={`${td} text-muted`}>
                  {[index.primary ? 'primary key' : index.unique ? 'unique' : null, index.partial ? 'partial' : null, index.method, index.valid ? null : 'invalid']
                    .filter(Boolean)
                    .join(', ')}
                </td>
                <td className={`${td} text-right font-mono text-xs tabular-nums`}>{formatBytes(index.sizeBytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {table.foreignKeys.length > 0 && (
        <section className="px-4 pb-4">
          <h3 className="mb-2 font-medium">Foreign keys</h3>
          <ul className="space-y-1 font-mono text-xs">
            {table.foreignKeys.map((key) => (
              <li key={key.name}>
                ({key.columns.join(', ')}) &rarr; {key.referencedTable} ({key.referencedColumns.join(', ')})
                <span className="text-muted"> on delete {key.onDelete}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}

function CollectionDetail({ collection, onQuery }: { collection: MongoCollection; onQuery: (name: string) => void }) {
  const count = describeCount(collection.documentCount);
  return (
    <article>
      <DetailHeader name={collection.name} onQuery={() => onQuery(collection.name)}>
        <Metric label="Documents" value={count.value} detail={count.detail} />
        <Metric label="Size with indexes" value={formatBytes(collection.totalBytes)} />
        <Metric label="Fields" value={collection.fields.length} detail={`from ${collection.sampledDocuments} sampled documents`} />
        <Metric label="Indexes" value={collection.indexes.length} />
      </DetailHeader>
      <section className="p-4">
        <h3 className="mb-2 font-medium">Fields, inferred from a sample</h3>
        <table className="w-full">
          <thead>
            <tr>
              <th className={th}>Path</th>
              <th className={th}>Types</th>
              <th className={`${th} text-right`}>In sample</th>
            </tr>
          </thead>
          <tbody>
            {collection.fields.map((field) => (
              <tr key={field.path}>
                <td className={`${td} font-mono text-xs`}>{field.path}</td>
                <td className={`${td} font-mono text-xs text-muted`}>{field.types.join(' | ')}</td>
                <td className={`${td} text-right text-muted tabular-nums`}>{Math.round(field.presence * 100)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="px-4 pb-4">
        <h3 className="mb-2 font-medium">Indexes</h3>
        <table className="w-full">
          <thead>
            <tr>
              <th className={th}>Name</th>
              <th className={th}>Keys</th>
              <th className={th}>Kind</th>
            </tr>
          </thead>
          <tbody>
            {collection.indexes.map((index) => (
              <tr key={index.name}>
                <td className={`${td} font-mono text-xs`}>{index.name}</td>
                <td className={`${td} font-mono text-xs text-muted`}>{JSON.stringify(index.keys)}</td>
                <td className={`${td} text-muted`}>{[index.unique && 'unique', index.partial && 'partial', index.sparse && 'sparse'].filter(Boolean).join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </article>
  );
}
