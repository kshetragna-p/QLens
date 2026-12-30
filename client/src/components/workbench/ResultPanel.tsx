import type { ReactNode } from 'react';
import type { ApiError } from '../../api/databases';
import type {
  MongoDocuments,
  PostgresRows,
  QueryExecution,
  QueryResult,
  TruncationReason,
} from '../../types/query';
import { ENGINE_NAMES, formatCount, formatLatency, formatTime } from '../../utils/format';

export type QueryOutcome =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'done'; result: QueryResult }
  | { phase: 'failed'; error: ApiError };

export function ResultPanel({ outcome }: { outcome: QueryOutcome }) {
  switch (outcome.phase) {
    case 'idle':
      return <p className="p-4 text-muted">Run a query to see its result here.</p>;
    case 'running':
      return <p className="p-4 text-muted">Running</p>;
    case 'failed':
      return <QueryFailure error={outcome.error} />;
    case 'done':
      return (
        <div className="flex h-full flex-col">
          <ResultSummary result={outcome.result} />
          <div className="min-h-0 flex-1 overflow-auto">
            {outcome.result.engine === 'postgres' ? (
              <RowTable result={outcome.result} />
            ) : (
              <DocumentList result={outcome.result} />
            )}
          </div>
        </div>
      );
  }
}

export function QueryFailure({ error }: { error: ApiError }) {
  return (
    <div role="alert">
      <div className="p-4">
        <p className="font-semibold text-down">{error.message}</p>
        {error.database?.hint && <p className="mt-1">{error.database.hint}</p>}
        <p className="mt-1 text-sm text-muted">
          Error code <code>{error.database?.code ?? error.code}</code>
        </p>
      </div>
      {error.execution && (
        <ExecutionDetails execution={error.execution}>
          Failed after {formatLatency(error.execution.applicationDurationMs)}.
        </ExecutionDetails>
      )}
    </div>
  );
}

function ResultSummary({ result }: { result: QueryResult }) {
  const noun = `${result.engine === 'postgres' ? 'row' : 'document'}${result.rowCount === 1 ? '' : 's'}`;
  const time = formatLatency(result.applicationDurationMs);

  return (
    <div role="status">
      <p className="px-3 pt-2 tabular-nums">
        <span className="font-semibold">
          {result.truncated && 'First '}
          {formatCount(result.rowCount)} {noun} in {time}
        </span>
        {result.truncationReason && (
          <span className="text-muted">. {TRUNCATION_TEXT[result.truncationReason]}</span>
        )}
      </p>
      <ExecutionDetails execution={result}>Time measured by QLens, including the driver and network.</ExecutionDetails>
    </div>
  );
}

const TRUNCATION_TEXT: Record<TruncationReason, string> = {
  row_limit: 'There are more. The time does not include them.',
  size_limit: 'There are more, but the result reached its size limit. The time does not include them.',
};

function ExecutionDetails({ execution, children }: { execution: QueryExecution; children: ReactNode }) {
  const { engine, executedAt, queryId, databaseDurationMs } = execution;
  return (
    <p className="border-b border-line px-3 pt-0.5 pb-2 text-xs text-muted tabular-nums">
      {ENGINE_NAMES[engine]} at {formatTime(executedAt)}. {children}{' '}
      {databaseDurationMs !== null && `The database reports ${formatLatency(databaseDurationMs)}. `}
      Query <span title="Find this ID in the server log">{queryId.slice(0, 8)}</span>
    </p>
  );
}

const NUMERIC_TYPES = new Set(['int2', 'int4', 'int8', 'float4', 'float8', 'numeric', 'money', 'oid']);

function RowTable({ result }: { result: PostgresRows }) {
  if (result.columns.length === 0) {
    return <p className="p-4 text-muted">The statement ran. It does not return rows.</p>;
  }

  return (
    <table className="border-separate border-spacing-0 text-sm">
      <thead>
        <tr>
          {result.columns.map((column, index) => (
            <th
              // Two columns can share a name, as in SELECT a.id, b.id.
              key={index}
              scope="col"
              className={`sticky top-0 border-b border-line bg-panel px-3 py-1 whitespace-nowrap ${alignment(column.type)}`}
            >
              <span className="block font-medium">{column.name}</span>
              <span className="block font-mono text-[11px] font-normal text-faint">{column.type}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {result.rows.map((row, rowIndex) => (
          <tr key={rowIndex} className="hover:bg-raised">
            {row.map((value, index) => (
              <td
                key={index}
                className={`max-w-xl border-b border-line/60 px-3 py-[3px] font-mono text-xs whitespace-pre-wrap tabular-nums ${alignment(result.columns[index]?.type)}`}
              >
                {value ?? <span className="text-faint">NULL</span>}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      {result.rows.length === 0 && (
        <tfoot>
          <tr>
            <td colSpan={result.columns.length} className="px-4 py-3 text-muted">
              No rows match.
            </td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}

function alignment(type: string | undefined): string {
  return type && NUMERIC_TYPES.has(type) ? 'text-right' : 'text-left';
}

function DocumentList({ result }: { result: MongoDocuments }) {
  if (result.documents.length === 0) return <p className="p-4 text-muted">No documents match.</p>;

  return (
    <ul>
      {result.documents.map((document, index) => (
        <li key={index} className="border-b border-line/60 px-3 py-2">
          <pre className="font-mono text-xs whitespace-pre-wrap">{JSON.stringify(document, null, 2)}</pre>
        </li>
      ))}
    </ul>
  );
}
