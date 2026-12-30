import type { ReactNode } from 'react';
import type { SchemaState } from '../../hooks/useSchema';
import type { MongoCollection, PostgresTable, RowCount } from '../../types/schema';
import { formatBytes, formatCount } from '../../utils/format';

interface SchemaExplorerProps {
  state: SchemaState;
  onReload: () => void;
  onCountExactly: () => void;
  /** Puts a query for this table or collection in the editor. */
  onSelect: (name: string) => void;
}

export function SchemaExplorer({ state, onReload, onCountExactly, onSelect }: SchemaExplorerProps) {
  if (state.phase === 'loading') return <p className="text-muted">Reading the schema</p>;

  if (state.phase === 'failed') {
    return (
      <div>
        <p className="text-down">{state.message}</p>
        <button type="button" onClick={onReload} className="button mt-3">
          Try again
        </button>
      </div>
    );
  }

  const { schema } = state;
  const count = schema.engine === 'postgres' ? schema.tables.length : schema.collections.length;
  const noun = schema.engine === 'postgres' ? 'Tables' : 'Collections';

  return (
    <section>
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold">{noun}</h2>
        <span className="flex gap-4 text-sm">
          {count > 0 && (
            <button type="button" onClick={onCountExactly} className="link">
              Count exactly
            </button>
          )}
          <button type="button" onClick={onReload} className="link">
            Reload
          </button>
        </span>
      </div>

      {count === 0 && (
        <p className="mt-2 text-muted">
          Nothing here yet. Run <code>npm run db:seed</code> to load the demo shop, then reload.
        </p>
      )}

      <ul className="mt-2">
        {schema.engine === 'postgres'
          ? schema.tables.map((table) => (
              <TableItem key={`${table.schema}.${table.name}`} table={table} onSelect={onSelect} />
            ))
          : schema.collections.map((collection) => (
              <CollectionItem key={collection.name} collection={collection} onSelect={onSelect} />
            ))}
      </ul>
    </section>
  );
}

function TableItem({ table, onSelect }: { table: PostgresTable; onSelect: (name: string) => void }) {
  return (
    <SchemaItem
      name={table.reference}
      summary={describeCount(table.rowCount, 'rows')}
      totalBytes={table.totalBytes}
      onSelect={() => onSelect(table.reference)}
    >
      <FieldList>
        {table.columns.map((column) => (
          <FieldRow
            key={column.name}
            name={column.name}
            type={column.type}
            note={describeColumn(table, column.name, column.nullable)}
          />
        ))}
      </FieldList>
      <IndexList
        indexes={table.indexes.map((index) => ({
          name: index.name,
          // Everything up to USING repeats the name and the table.
          detail: index.definition.replace(/^.* USING /, ''),
          note: `${index.unique ? 'unique, ' : ''}${formatBytes(index.sizeBytes)}`,
        }))}
      />
    </SchemaItem>
  );
}

function describeColumn(table: PostgresTable, name: string, nullable: boolean): string {
  const notes: string[] = [];
  if (table.primaryKey.includes(name)) {
    notes.push(table.primaryKey.length > 1 ? 'part of the primary key' : 'primary key');
  }
  for (const key of table.foreignKeys) {
    const position = key.columns.indexOf(name);
    if (position >= 0) notes.push(`refers to ${key.referencedTable}.${key.referencedColumns[position]}`);
  }
  if (nullable) notes.push('can be null');
  return notes.join(', ');
}

/** "about" marks an estimate, so that the two kinds of count cannot be confused. */
function describeCount({ estimated, exact }: RowCount, noun: string): string {
  if (exact !== null) return `${formatCount(exact)} ${noun}`;
  return estimated === null ? 'not analysed' : `about ${formatCount(estimated)} ${noun}`;
}

interface CollectionItemProps {
  collection: MongoCollection;
  onSelect: (name: string) => void;
}

function CollectionItem({ collection, onSelect }: CollectionItemProps) {
  return (
    <SchemaItem
      name={collection.name}
      summary={describeCount(collection.documentCount, 'documents')}
      totalBytes={collection.totalBytes}
      onSelect={() => onSelect(collection.name)}
    >
      <FieldList>
        {collection.fields.map((field) => (
          <FieldRow
            key={field.path}
            name={field.path}
            type={field.types.join(' or ')}
            note={field.presence < 1 ? `in ${Math.round(field.presence * 100)}% of the sample` : ''}
          />
        ))}
      </FieldList>
      <p className="mt-2 text-sm text-muted">
        Fields found in {collection.sampledDocuments} sampled documents.
      </p>
      <IndexList
        indexes={collection.indexes.map((index) => ({
          name: index.name,
          detail: JSON.stringify(index.keys),
          note: index.unique ? 'unique' : '',
        }))}
      />
    </SchemaItem>
  );
}

interface SchemaItemProps {
  name: string;
  summary: string;
  totalBytes: number;
  onSelect: () => void;
  children: ReactNode;
}

function SchemaItem({ name, summary, totalBytes, onSelect, children }: SchemaItemProps) {
  return (
    <li className="border-b border-line last:border-b-0">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-baseline gap-2 py-2">
          <svg viewBox="0 0 10 10" aria-hidden="true" className="size-2.5 shrink-0 group-open:rotate-90">
            <path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
          <span className="font-semibold break-all">{name}</span>
          <span className="ml-auto text-right text-sm text-muted tabular-nums">{summary}</span>
        </summary>
        <div className="pb-4 pl-4.5">
          <p className="mb-2 flex justify-between text-sm">
            <button type="button" onClick={onSelect} className="link">
              Query this
            </button>
            <span className="text-muted">{formatBytes(totalBytes)} with indexes</span>
          </p>
          {children}
        </div>
      </details>
    </li>
  );
}

function FieldList({ children }: { children: ReactNode }) {
  return <ul className="space-y-1 text-sm">{children}</ul>;
}

function FieldRow({ name, type, note }: { name: string; type: string; note: string }) {
  return (
    <li>
      <span className="flex justify-between gap-3">
        <span className="break-all">{name}</span>
        <span className="text-right text-muted">{type}</span>
      </span>
      {note && <span className="block text-xs text-muted">{note}</span>}
    </li>
  );
}

function IndexList({ indexes }: { indexes: { name: string; detail: string; note: string }[] }) {
  return (
    <div className="mt-3 text-sm">
      <h3 className="font-semibold">Indexes</h3>
      <ul className="mt-1 space-y-1">
        {indexes.map((index) => (
          <li key={index.name}>
            <span className="break-all">{index.name}</span>
            <span className="block text-xs break-all text-muted">
              {index.detail}
              {index.note && `, ${index.note}`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
