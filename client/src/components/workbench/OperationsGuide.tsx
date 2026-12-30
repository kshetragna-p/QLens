import type { SupportedOperations } from '../../types/operations';
import { formatBytes, formatCount } from '../../utils/format';

interface OperationsGuideProps {
  operations: SupportedOperations;
  onUseExample: (query: string) => void;
}

/** What the engine accepts, as reported by the server itself. */
export function OperationsGuide({ operations, onUseExample }: OperationsGuideProps) {
  const { allowed, rejected, examples, limits } = operations;

  return (
    <details className="mt-6 border-t border-line pt-4">
      <summary className="cursor-pointer font-semibold">What can I run?</summary>
      <div className="space-y-4 pt-3 text-sm">
        <div>
          <h3 className="font-semibold">Start from one of these</h3>
          <ul className="mt-1 space-y-1">
            {examples.map(({ title, query }) => (
              <li key={title}>
                <button type="button" onClick={() => onUseExample(query)} className="link text-left">
                  {title}
                </button>
              </li>
            ))}
          </ul>
        </div>
        <Groups groups={allowed} />
        <div>
          <h3 className="font-semibold">Limits</h3>
          <p className="mt-1 text-muted">
            {formatCount(limits.maxRows.max)} rows, {formatBytes(limits.maxResultBytes)} and{' '}
            {limits.timeoutMs.default / 1000} seconds for each query.
          </p>
        </div>
        <h3 className="font-semibold text-down">Refused</h3>
        <Groups groups={rejected} />
      </div>
    </details>
  );
}

function Groups({ groups }: { groups: SupportedOperations['allowed'] }) {
  return groups.map(({ title, names }) => (
    <div key={title}>
      <h3 className="font-semibold">{title}</h3>
      <p className="mt-1 text-muted">{names.join(', ')}</p>
    </div>
  ));
}
