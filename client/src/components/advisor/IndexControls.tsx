import type { IndexOverview } from '../../types/advisor';
import { formatLatency } from '../../utils/format';

interface IndexControlsProps {
  overview: IndexOverview | null;
  error: string | null;
  onDrop: (target: string, indexName: string) => void;
}

/** The indexes on the demo dataset, which of them QLens may drop, and the change log. */
export function IndexControls({ overview, error, onDrop }: IndexControlsProps) {
  if (error) return <p className="text-sm text-down">{error}</p>;
  if (!overview) return <p className="text-sm text-muted">Loading the indexes</p>;
  if (!overview.controlsEnabled) return <p className="text-sm text-muted">{overview.controlsProblem}</p>;

  const created = overview.indexes.filter(({ createdByQLens }) => createdByQLens);
  return (
    <div className="space-y-4 text-sm">
      <section>
        <h4 className="mb-1 font-semibold">Indexes QLens created</h4>
        {created.length === 0 ? (
          <p className="text-muted">
            None. Indexes from the dataset itself, and any added by hand, cannot be dropped here.
          </p>
        ) : (
          <ul className="space-y-2">
            {created.map(({ target, name, definition }) => (
              <li key={`${target}/${name}`} className="flex flex-wrap items-baseline gap-x-3">
                <code className="font-mono">{name}</code>
                <span className="min-w-0 flex-1 truncate text-muted" title={definition}>
                  {target}
                </span>
                <button type="button" className="link" onClick={() => onDrop(target, name)}>
                  Drop
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <details>
        <summary className="cursor-pointer font-semibold">
          Other indexes ({overview.indexes.length - created.length}), which the page will not drop
        </summary>
        <ul className="mt-2 space-y-1">
          {overview.indexes
            .filter(({ createdByQLens }) => !createdByQLens)
            .map(({ target, name, protectedReason }) => (
              <li key={`${target}/${name}`}>
                <code className="font-mono">{name}</code>{' '}
                <span className="text-muted">
                  on {target}. {protectedReason}
                </span>
              </li>
            ))}
        </ul>
      </details>

      <details>
        <summary className="cursor-pointer font-semibold">Change log ({overview.changes.length})</summary>
        {overview.changes.length === 0 ? (
          <p className="mt-2 text-muted">No index has been created or dropped from this page yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 pr-3 font-normal">When</th>
                  <th className="py-1 pr-3 font-normal">Change</th>
                  <th className="py-1 pr-3 font-normal">Index</th>
                  <th className="py-1 pr-3 font-normal">Result</th>
                </tr>
              </thead>
              <tbody>
                {overview.changes.map((change) => (
                  <tr key={change.id} className="border-t border-line align-top">
                    <td className="py-1 pr-3 whitespace-nowrap">{new Date(change.changedAt).toLocaleString()}</td>
                    <td className="py-1 pr-3">{change.action === 'create' ? 'Created' : 'Dropped'}</td>
                    <td className="py-1 pr-3">
                      <code className="font-mono">{change.indexName}</code>{' '}
                      <span className="text-muted">on {change.target}</span>
                    </td>
                    <td className="py-1 pr-3">
                      {change.succeeded ? (
                        `Done in ${change.durationMs === null ? '?' : formatLatency(change.durationMs)}`
                      ) : (
                        <span className="text-down">Failed: {change.errorMessage}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </div>
  );
}
