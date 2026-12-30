import type { QueryResult } from '../../types/query';
import { CopyButton } from '../ui/CopyButton';
import { ResultPanel, type QueryOutcome } from '../workbench/ResultPanel';

/** Rows as tab-separated text, which pastes into a spreadsheet as cells. NULL stays NULL. */
export function resultAsText(result: QueryResult): string {
  if (result.engine === 'mongodb') return JSON.stringify(result.documents, null, 2);
  const clean = (value: string | null) => (value === null ? 'NULL' : value.replace(/[\t\r\n]+/g, ' '));
  return [result.columns.map(({ name }) => name).join('\t'), ...result.rows.map((row) => row.map(clean).join('\t'))].join('\n');
}

export function ResultsTab({ outcome }: { outcome: QueryOutcome }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {outcome.phase === 'done' && (
        <div className="flex h-8 shrink-0 items-center justify-end gap-1 border-b border-line px-2">
          <span className="mr-auto pl-1 text-xs text-faint">
            {outcome.result.engine === 'postgres' ? 'Copies as tab-separated rows, with a header' : 'Copies as a JSON array'}
          </span>
          <CopyButton text={resultAsText(outcome.result)} label="Copy the result" />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <ResultPanel outcome={outcome} />
      </div>
    </div>
  );
}
