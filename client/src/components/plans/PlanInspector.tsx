import { useState, type ReactNode } from 'react';
import type {
  ExecutionPlan,
  Fact,
  MongoPlanNode,
  PlanDiagnostic,
  PlanNode,
  PostgresBuffers,
  PostgresPlanNode,
} from '../../types/plan';
import { formatCount } from '../../utils/format';
import { formatCost, formatPlanTime, formatShare, plural } from '../../utils/plan-format';

interface PlanInspectorProps {
  plan: ExecutionPlan;
  selected: PlanNode | null;
  onSelect: (id: string | null) => void;
}

type Tab = 'details' | 'json';

/** The plan as a whole when nothing is selected, otherwise one node. */
export function PlanInspector({ plan, selected, onSelect }: PlanInspectorProps) {
  const [tab, setTab] = useState<Tab>('details');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-3 border-b border-line px-4 py-2">
        {selected ? (
          <button type="button" className="link text-sm" onClick={() => onSelect(null)}>
            Whole plan
          </button>
        ) : (
          <p className="text-sm font-semibold">Whole plan</p>
        )}
        <div role="tablist" aria-label="Inspector view" className="ml-auto flex gap-1 text-sm">
          {(['details', 'json'] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="tab"
              aria-selected={tab === option}
              onClick={() => setTab(option)}
              className="cursor-pointer rounded-sm px-2 py-0.5 text-muted aria-selected:bg-raised aria-selected:text-ink"
            >
              {option === 'details' ? 'Details' : 'JSON'}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 overflow-auto px-4 py-3">
        {tab === 'json' ? (
          <RawJson plan={plan} selected={selected} />
        ) : selected ? (
          <NodeDetails node={selected} mode={plan.mode} />
        ) : (
          <PlanOverview plan={plan} onSelect={onSelect} />
        )}
      </div>
    </div>
  );
}

function RawJson({ plan, selected }: { plan: ExecutionPlan; selected: PlanNode | null }) {
  const database = plan.engine === 'postgres' ? 'PostgreSQL' : 'MongoDB';
  return (
    <>
      <p className="mb-2 text-sm text-muted">
        {selected
          ? `${selected.operation} as ${database} reported it, without the steps below it.`
          : `The complete explain output, exactly as ${database} returned it.`}
      </p>
      <pre className="font-mono text-xs whitespace-pre-wrap">
        {JSON.stringify(selected ? selected.raw : plan.raw, null, 2)}
      </pre>
    </>
  );
}

function PlanOverview({ plan, onSelect }: { plan: ExecutionPlan; onSelect: (id: string | null) => void }) {
  const nodeNames = new Map<string, string>(plan.nodes.map((node) => [node.id, node.operation]));
  const warnings = plan.diagnostics.filter(({ severity }) => severity === 'warning');
  const notes = plan.diagnostics.filter(({ severity }) => severity === 'info');

  return (
    <>
      {plan.engine === 'postgres' ? <PostgresSummary plan={plan} /> : <MongoSummary plan={plan} />}
      <Section title="Signals">
        <p className="mb-2 text-sm text-muted">
          {plan.diagnostics.length === 0
            ? plan.mode === 'estimated'
              ? 'An estimated plan has no measurements to check. Switch to Actual to look for signals.'
              : 'Nothing stood out in this plan.'
            : 'Places worth a look. A signal is a clue, not proof of a performance problem.'}
        </p>
        <ul className="space-y-2">
          {[...warnings, ...notes].map((diagnostic, index) => (
            <li key={`${diagnostic.code}-${diagnostic.nodeId ?? 'plan'}-${index}`}>
              <DiagnosticItem
                diagnostic={diagnostic}
                where={diagnostic.nodeId ? nodeNames.get(diagnostic.nodeId) : undefined}
                onSelect={diagnostic.nodeId ? () => onSelect(diagnostic.nodeId) : undefined}
              />
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

function DiagnosticItem({
  diagnostic,
  where,
  onSelect,
}: {
  diagnostic: PlanDiagnostic;
  where?: string;
  onSelect?: () => void;
}) {
  const tone = diagnostic.severity === 'warning' ? 'border-warn' : 'border-line';
  return (
    <div className={`border-l-4 ${tone} pl-3 text-sm`}>
      <p className="font-semibold">{diagnostic.title}</p>
      <p className="text-muted">{diagnostic.detail}</p>
      {onSelect && where && (
        <button type="button" className="link mt-0.5" onClick={onSelect}>
          Show {where}
        </button>
      )}
    </div>
  );
}

function PostgresSummary({ plan }: { plan: Extract<ExecutionPlan, { engine: 'postgres' }> }) {
  const { summary } = plan;
  return (
    <Section title={plan.mode === 'actual' ? 'Measured by PostgreSQL' : 'Estimated by the planner'}>
      <Metrics
        rows={[
          ['Planning time', summary.planningTimeMs !== null && formatPlanTime(summary.planningTimeMs)],
          ['Execution time', summary.executionTimeMs !== null && formatPlanTime(summary.executionTimeMs)],
          ['Total cost', `${formatCost(summary.totalCost)} cost units`],
          ['Rows estimated', formatCount(summary.estimatedRows)],
          ['Rows returned', summary.actualRows !== null && formatCount(summary.actualRows)],
        ]}
      />
      <p className="mt-2 text-sm text-muted">
        A cost is the planner's own unit for comparing plans, not a time.
        {plan.mode === 'actual' && ' Timing every step adds overhead, so the query alone usually runs faster.'}
      </p>
      {summary.buffers && <BufferTable buffers={summary.buffers} />}
      {summary.settings.length > 0 && (
        <>
          <h4 className="mt-3 text-sm font-semibold">Settings that differ from the default</h4>
          <FactList facts={summary.settings} />
        </>
      )}
    </Section>
  );
}

function MongoSummary({ plan }: { plan: Extract<ExecutionPlan, { engine: 'mongodb' }> }) {
  const { summary } = plan;
  const engineName = {
    classic: 'Classic',
    sbe: 'Slot-based (SBE)',
    unknown: 'Not reported',
  }[summary.queryEngine];
  return (
    <Section title={plan.mode === 'actual' ? 'Measured by MongoDB' : 'Chosen by the query planner'}>
      <Metrics
        rows={[
          ['Collection', summary.namespace],
          ['Query engine', engineName],
          ['Execution time', summary.executionTimeMs !== null && `${formatCount(summary.executionTimeMs)} ms`],
          ['Documents returned', summary.nReturned !== null && formatCount(summary.nReturned)],
          ['Documents examined', summary.totalDocsExamined !== null && formatCount(summary.totalDocsExamined)],
          ['Index keys examined', summary.totalKeysExamined !== null && formatCount(summary.totalKeysExamined)],
          ['Plans rejected', formatCount(summary.rejectedPlans)],
          ['Pipeline stages after the query', summary.pipelineStages > 0 && formatCount(summary.pipelineStages)],
        ]}
      />
      <p className="mt-2 text-sm text-muted">
        MongoDB rounds stage times to whole milliseconds, and each includes the stages below it.
      </p>
    </Section>
  );
}

function NodeDetails({ node, mode }: { node: PlanNode; mode: ExecutionPlan['mode'] }) {
  return (
    <>
      <h3 className="font-semibold">{node.operation}</h3>
      {(node.role ?? node.target) && (
        <p className="text-sm text-muted">{[node.role, node.target].filter(Boolean).join(': ')}</p>
      )}
      {node.diagnostics.length > 0 && (
        <ul className="mt-3 space-y-2">
          {node.diagnostics.map((diagnostic) => (
            <li key={diagnostic.code}>
              <DiagnosticItem diagnostic={diagnostic} />
            </li>
          ))}
        </ul>
      )}
      {node.engine === 'postgres' ? <PostgresNodeMetrics node={node} /> : <MongoNodeMetrics node={node} mode={mode} />}
      {node.facts.length > 0 && (
        <Section title="From the plan">
          <FactList facts={node.facts} />
        </Section>
      )}
    </>
  );
}

function PostgresNodeMetrics({ node }: { node: PostgresPlanNode }) {
  const { estimate, actual } = node;
  return (
    <>
      <Section title="Estimate">
        <Metrics
          rows={[
            ['Startup cost', formatCost(estimate.startupCost)],
            ['Total cost', formatCost(estimate.totalCost)],
            ['Rows per loop', formatCount(estimate.rows)],
            ['Row width', `${formatCount(estimate.width)} bytes`],
          ]}
        />
        <p className="mt-1 text-sm text-muted">Costs are in planner units and include the steps below.</p>
      </Section>
      {actual && actual.loops === 0 && (
        <Section title="Actual">
          <p className="text-sm">Never executed. PostgreSQL did not need this step for this run.</p>
        </Section>
      )}
      {actual && actual.loops > 0 && (
        <Section title="Actual">
          <Metrics
            rows={[
              [
                'Loops',
                actual.parallelProcesses
                  ? `${formatCount(actual.loops)}, one per parallel process`
                  : formatCount(actual.loops),
              ],
              ['Rows per loop', formatCount(actual.rowsPerLoop)],
              ['Rows in total', formatCount(actual.totalRows)],
              [
                'Time per loop',
                `${formatPlanTime(actual.startupTimeMs)} to first row, ${formatPlanTime(actual.totalTimeMsPerLoop)} to last`,
              ],
              ['Time with steps below', formatPlanTime(actual.inclusiveTimeMs)],
              ['Own time', formatPlanTime(actual.selfTimeMs)],
              ['Share of execution', actual.selfShare !== null && formatShare(actual.selfShare)],
            ]}
          />
          <p className="mt-1 text-sm text-muted">
            PostgreSQL reports rows and times as averages for one loop. Own time is this step's time minus that of the
            steps below it.
          </p>
          {actual.timingNote && <p className="mt-1 text-sm text-warn">{actual.timingNote}</p>}
        </Section>
      )}
      {node.rowsRemoved.length > 0 && (
        <Section title="Rows discarded">
          <Metrics
            rows={node.rowsRemoved.map(({ label, perLoop, total }) => [
              `Removed ${label}`,
              total === perLoop ? formatCount(total) : `${formatCount(total)} (${formatCount(perLoop)} per loop)`,
            ])}
          />
        </Section>
      )}
      {node.buffers && <BufferTable buffers={node.buffers} />}
    </>
  );
}

function MongoNodeMetrics({ node, mode }: { node: MongoPlanNode; mode: ExecutionPlan['mode'] }) {
  const { stats } = node;
  return (
    <Section title={node.layer === 'pipeline' ? 'Aggregation stage' : 'Query stage'}>
      {stats ? (
        <>
          <Metrics
            rows={[
              ['Documents returned', stats.nReturned !== null && formatCount(stats.nReturned)],
              [
                'Time, with stages below',
                stats.executionTimeMillisEstimate !== null &&
                  `About ${formatCount(stats.executionTimeMillisEstimate)} ms`,
              ],
              ['Documents examined', stats.docsExamined !== null && formatCount(stats.docsExamined)],
              ['Index keys examined', stats.keysExamined !== null && formatCount(stats.keysExamined)],
            ]}
          />
          {stats.other.length > 0 && (
            <div className="mt-2">
              <Metrics rows={stats.other.map(({ label, value }) => [label, value])} />
            </div>
          )}
        </>
      ) : (
        <p className="text-sm text-muted">
          {mode === 'estimated'
            ? 'An estimated plan has no measurements. Switch to Actual to run the command and measure it.'
            : 'MongoDB reported no measurements for this stage.'}
        </p>
      )}
    </Section>
  );
}

function BufferTable({ buffers }: { buffers: PostgresBuffers }) {
  const rows: [string, number][] = [
    ['Shared, found in memory', buffers.sharedHit],
    ['Shared, read from disk or the OS cache', buffers.sharedRead],
    ['Shared, dirtied', buffers.sharedDirtied],
    ['Shared, written', buffers.sharedWritten],
    ['Local, found in memory', buffers.localHit],
    ['Local, read', buffers.localRead],
    ['Temporary, read', buffers.tempRead],
    ['Temporary, written', buffers.tempWritten],
  ];
  const used = rows.filter(([, value]) => value > 0);
  return (
    <Section title="Buffers">
      {used.length === 0 ? (
        <p className="text-sm text-muted">No blocks were touched.</p>
      ) : (
        <Metrics rows={used.map(([label, value]) => [label, plural(value, 'block')])} />
      )}
      <p className="mt-1 text-sm text-muted">Blocks of 8 kB, including the steps below.</p>
    </Section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4 first:mt-0">
      <h4 className="mb-1.5 text-sm font-semibold">{title}</h4>
      {children}
    </section>
  );
}

function Metrics({ rows }: { rows: [string, string | null | false | undefined][] }) {
  const shown = rows.filter((row): row is [string, string] => typeof row[1] === 'string');
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-sm">
      {shown.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="text-right tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function FactList({ facts }: { facts: Fact[] }) {
  return (
    <dl className="mt-1 space-y-1 text-sm">
      {facts.map(({ label, value }, index) => (
        <div key={`${label}-${index}`}>
          <dt className="text-muted">{label}</dt>
          <dd className="font-mono text-xs break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
