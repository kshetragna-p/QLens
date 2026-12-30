import { useState } from 'react';
import type { IndexRecommendation } from '../../types/advisor';

interface RecommendationCardProps {
  recommendation: IndexRecommendation;
  /** Null when the index controls are off. */
  onCreate: (() => void) | null;
  onShowNode: (nodeId: string) => void;
  /** A narrow layout for the workspace inspector: benefits, costs and limits fold away. */
  compact?: boolean;
}

const ROLE_TEXT = { equality: 'equality', range: 'range', sort: 'sort order', join: 'join' } as const;

export function RecommendationCard({ recommendation, onCreate, onShowNode, compact = false }: RecommendationCardProps) {
  const [copied, setCopied] = useState(false);
  const { columns, evidence } = recommendation;

  async function copy() {
    try {
      await navigator.clipboard.writeText(recommendation.command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <article aria-labelledby={`title-${recommendation.id}`} className="rounded border border-line bg-field">
      <header className={`border-b border-line ${compact ? "px-3 py-2" : "px-4 py-3"}`}>
        <h3 id={`title-${recommendation.id}`} className="font-semibold">
          {recommendation.title}
        </h3>
        <p className="mt-0.5 text-sm text-muted">
          Rule <code className="font-mono">{recommendation.ruleId}</code>
          {recommendation.relatedRules.length > 0 && (
            <>
              , also <code className="font-mono">{recommendation.relatedRules.join(', ')}</code>
            </>
          )}
          {recommendation.basis === 'estimated' && '. Based on estimates, not measurements'}
        </p>
      </header>

      <div className={`space-y-4 text-sm ${compact ? "px-3 py-2.5" : "px-4 py-3"}`}>
        <section>
          <h4 className="mb-1 font-semibold">Keys, in this order</h4>
          <ol className="list-decimal pl-5">
            {columns.map((column) => (
              <li key={column.name}>
                <code className="font-mono">{column.name}</code>
                {column.order === 'desc' && ' descending'}
                <span className="text-muted"> for the {ROLE_TEXT[column.role]}</span>
              </li>
            ))}
          </ol>
        </section>

        <section>
          <h4 className="mb-1 font-semibold">Evidence from the plan</h4>
          <ul className="space-y-1">
            {evidence.map((item) => (
              <li key={item.text}>
                {item.text}{' '}
                {item.nodeId && (
                  <button type="button" className="link" onClick={() => onShowNode(item.nodeId ?? '')}>
                    Show in plan
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h4 className="mb-1 font-semibold">Why</h4>
          <p>{recommendation.reason}</p>
        </section>

        <section>
          <div className="mb-1 flex items-baseline gap-3">
            <h4 className="font-semibold">Command</h4>
            <button type="button" className="link" onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="overflow-x-auto rounded border border-line bg-page p-2.5 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
            {recommendation.command}
          </pre>
        </section>

        {compact ? (
          <details>
            <summary className="link cursor-pointer">What it improves, what it costs, and its limits</summary>
            <div className="mt-3 space-y-4">
              <List title="What it can improve" items={recommendation.benefits} />
              <List title="What it costs" items={recommendation.tradeoffs} />
              <List title="Limits of this advice" items={recommendation.limitations} />
            </div>
          </details>
        ) : (
          <>
            <List title="What it can improve" items={recommendation.benefits} />
            <List title="What it costs" items={recommendation.tradeoffs} />
            <List title="Limits of this advice" items={recommendation.limitations} />
          </>
        )}
      </div>

      <footer className={`flex flex-wrap items-center gap-3 border-t border-line ${compact ? "px-3 py-2" : "px-4 py-3"}`}>
        {onCreate ? (
          <button type="button" className="button-primary" onClick={onCreate}>
            Create this index
          </button>
        ) : (
          <p className="text-sm text-muted">
            Copy the command to run it yourself, or set up the index controls to create it here.
          </p>
        )}
      </footer>
    </article>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <section>
      <h4 className="mb-1 font-semibold">{title}</h4>
      <ul className="list-disc space-y-1 pl-5">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
