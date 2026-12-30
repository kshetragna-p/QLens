import { Activity, CircleExclamationPoint, Info } from 'lucide-react';
import type { PlanOutcome } from '../plans/PlanPanel';
import type { ExecutionPlan, MongoPlanNode, PlanDiagnostic, PostgresPlanNode } from '../../types/plan';
import { ENGINE_NAMES, formatCount, formatLatency } from '../../utils/format';
import { CATEGORY_COLOURS, CATEGORY_NAMES, planCategory } from '../../utils/plan-category';
import { formatCost, formatPlanTime, formatShare } from '../../utils/plan-format';
import type { DatabaseEngine } from '../../types/engine';
import { EmptyState, Loading, Metric } from '../ui/States';
import { QueryFailure } from '../workbench/ResultPanel';

interface ProfileTabProps {
  engine: DatabaseEngine;
  outcome: PlanOutcome;
  /** Opens the plan with this step selected. */
  onShowNode: (nodeId: string) => void;
  onAnalyze: () => void;
}

/** The numbers of one plan: what the database reported, and where the time went. */
export function ProfileTab({ engine, outcome, onShowNode, onAnalyze }: ProfileTabProps) {
  switch (outcome.phase) {
    case 'idle':
      return (
        <EmptyState icon={<Activity size={22} />} title="No profile yet">
          <p>
            Analyze the query to run it once with measurement. {ENGINE_NAMES[engine]} reports the time and work of every step.
          </p>
          <button type="button" className="button mt-3" onClick={onAnalyze}>
            Analyze query
          </button>
        </EmptyState>
      );
    case 'running':
      return <Loading>Asking {ENGINE_NAMES[engine]} for its plan</Loading>;
    case 'failed':
      return <QueryFailure error={outcome.error} />;
    case 'done': {
      const { plan, applicationDurationMs } = outcome.result;
      return (
        <div className="h-full overflow-auto">
          <div className="space-y-5 p-4">
            <p className="text-xs text-faint">
              {plan.mode === 'actual'
                ? 'Measured: the query ran once inside a read-only transaction.'
                : 'Estimated: the query did not run. Times and counts appear after Analyze.'}
            </p>
            {plan.engine === 'postgres' ? <PostgresMetrics plan={plan} roundTrip={applicationDurationMs} /> : <MongoMetrics plan={plan} roundTrip={applicationDurationMs} />}
            {plan.engine === 'postgres' ? (
              <PostgresSteps nodes={plan.nodes} measured={plan.mode === 'actual'} onShowNode={onShowNode} />
            ) : (
              <MongoStages nodes={plan.nodes} onShowNode={onShowNode} />
            )}
            <Signals diagnostics={plan.diagnostics} onShowNode={onShowNode} />
          </div>
        </div>
      );
    }
  }
}

type PostgresPlan = Extract<ExecutionPlan, { engine: 'postgres' }>;
type MongoPlan = Extract<ExecutionPlan, { engine: 'mongodb' }>;

const dash = '\u2014';

function PostgresMetrics({ plan, roundTrip }: { plan: PostgresPlan; roundTrip: number }) {
  const { summary } = plan;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
      <Metric label="Execution time" value={summary.executionTimeMs === null ? dash : formatPlanTime(summary.executionTimeMs)} detail="reported by PostgreSQL" />
      <Metric label="Planning time" value={summary.planningTimeMs === null ? dash : formatPlanTime(summary.planningTimeMs)} detail="reported by PostgreSQL" />
      <Metric label="Round trip" value={formatLatency(roundTrip)} detail="measured by QLens" />
      <Metric label="Rows returned" value={summary.actualRows === null ? dash : formatCount(summary.actualRows)} detail={`estimated ${formatCount(summary.estimatedRows)}`} />
      <Metric label="Total cost" value={formatCost(summary.totalCost)} detail="planner units, not ms" />
      <Metric label="Buffer hits" value={summary.buffers ? formatCount(summary.buffers.sharedHit) : dash} detail="8 kB pages in memory" />
      <Metric label="Buffer reads" value={summary.buffers ? formatCount(summary.buffers.sharedRead) : dash} detail="pages from the OS or disk" />
      <Metric label="Steps" value={formatCount(plan.nodes.length)} detail={`${plan.diagnostics.filter(({ severity }) => severity === 'warning').length} with warnings`} />
    </dl>
  );
}

function MongoMetrics({ plan, roundTrip }: { plan: MongoPlan; roundTrip: number }) {
  const { summary } = plan;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
      <Metric label="Execution time" value={summary.executionTimeMs === null ? dash : `${summary.executionTimeMs} ms`} detail="reported by MongoDB, whole ms" />
      <Metric label="Round trip" value={formatLatency(roundTrip)} detail="measured by QLens" />
      <Metric label="Returned" value={summary.nReturned === null ? dash : formatCount(summary.nReturned)} detail="documents" />
      <Metric label="Documents examined" value={summary.totalDocsExamined === null ? dash : formatCount(summary.totalDocsExamined)} />
      <Metric label="Keys examined" value={summary.totalKeysExamined === null ? dash : formatCount(summary.totalKeysExamined)} />
      <Metric label="Rejected plans" value={formatCount(summary.rejectedPlans)} />
      <Metric label="Query engine" value={summary.queryEngine === 'sbe' ? 'Slot-based' : summary.queryEngine === 'classic' ? 'Classic' : 'Unknown'} />
      <Metric label="Pipeline stages" value={formatCount(summary.pipelineStages)} detail="after the query layer" />
    </dl>
  );
}

function CategoryMark({ node }: { node: PostgresPlanNode | MongoPlanNode }) {
  const category = planCategory(node);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span aria-hidden="true" className="h-3.5 w-1 shrink-0 rounded-sm" style={{ background: CATEGORY_COLOURS[category] }} />
      <span className="truncate">
        {node.operation}
        {node.target && <span className="text-muted"> on {node.target}</span>}
      </span>
      <span className="sr-only">({CATEGORY_NAMES[category]})</span>
    </span>
  );
}

function PostgresSteps({ nodes, measured, onShowNode }: { nodes: PostgresPlanNode[]; measured: boolean; onShowNode: (id: string) => void }) {
  if (!measured) {
    const byCost = [...nodes].sort((a, b) => b.estimate.totalCost - a.estimate.totalCost).slice(0, 8);
    return (
      <StepTable title="Steps by estimated total cost" headers={['Step', 'Total cost', 'Estimated rows']}>
        {byCost.map((node) => (
          <StepRow key={node.id} node={node} onShowNode={onShowNode} cells={[formatCost(node.estimate.totalCost), formatCount(node.estimate.rows)]} />
        ))}
      </StepTable>
    );
  }
  const byTime = nodes.filter((node) => node.actual).sort((a, b) => (b.actual?.selfTimeMs ?? 0) - (a.actual?.selfTimeMs ?? 0)).slice(0, 8);
  return (
    <StepTable title="Where the time went: steps by own time" headers={['Step', 'Own time', 'Share', 'Rows', 'Loops']}>
      {byTime.map((node) => (
        <StepRow
          key={node.id}
          node={node}
          onShowNode={onShowNode}
          cells={[
            formatPlanTime(node.actual?.selfTimeMs ?? 0),
            node.actual?.selfShare === null || node.actual?.selfShare === undefined ? dash : formatShare(node.actual.selfShare),
            formatCount(node.actual?.totalRows ?? 0),
            formatCount(node.actual?.loops ?? 0),
          ]}
        />
      ))}
    </StepTable>
  );
}

function MongoStages({ nodes, onShowNode }: { nodes: MongoPlanNode[]; onShowNode: (id: string) => void }) {
  const show = (value: number | null | undefined) => (value === null || value === undefined ? dash : formatCount(value));
  return (
    <StepTable title="Stages, from the top of the plan" headers={['Stage', 'Returned', 'Docs examined', 'Keys examined']}>
      {nodes.map((node) => (
        <StepRow key={node.id} node={node} onShowNode={onShowNode} cells={[show(node.stats?.nReturned), show(node.stats?.docsExamined), show(node.stats?.keysExamined)]} />
      ))}
    </StepTable>
  );
}

function StepTable({ title, headers, children }: { title: string; headers: string[]; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 font-medium">{title}</h3>
      <div className="overflow-x-auto rounded border border-line">
        <table className="w-full text-left">
          <thead className="bg-panel text-xs text-muted">
            <tr>
              {headers.map((header, index) => (
                <th key={header} scope="col" className={`px-3 py-1.5 font-normal ${index > 0 ? 'text-right' : ''}`}>
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </section>
  );
}

function StepRow({ node, cells, onShowNode }: { node: PostgresPlanNode | MongoPlanNode; cells: string[]; onShowNode: (id: string) => void }) {
  return (
    <tr className="border-t border-line hover:bg-raised">
      <td className="w-[55%] max-w-0 px-3 py-1.5">
        <button type="button" className="flex w-full min-w-0 cursor-pointer text-left" onClick={() => onShowNode(node.id)} title="Show this step in the plan">
          <CategoryMark node={node} />
        </button>
      </td>
      {cells.map((cell, index) => (
        <td key={index} className="px-3 py-1.5 text-right font-mono text-xs whitespace-nowrap tabular-nums">
          {cell}
        </td>
      ))}
    </tr>
  );
}

function Signals({ diagnostics, onShowNode }: { diagnostics: PlanDiagnostic[]; onShowNode: (id: string) => void }) {
  if (diagnostics.length === 0) return <p className="text-muted">No signals: nothing in this plan matched a diagnostic rule.</p>;
  return (
    <section>
      <h3 className="mb-2 font-medium">Signals</h3>
      <ul className="space-y-2">
        {diagnostics.map((diagnostic, index) => (
          <li key={`${diagnostic.code}-${index}`} className="flex gap-2">
            {diagnostic.severity === 'warning' ? (
              <CircleExclamationPoint size={15} className="mt-0.5 shrink-0 text-warn" aria-label="Warning" />
            ) : (
              <Info size={15} className="mt-0.5 shrink-0 text-muted" aria-label="Information" />
            )}
            <div className="min-w-0">
              <p>
                {diagnostic.title}{' '}
                {diagnostic.nodeId && (
                  <button type="button" className="link text-xs" onClick={() => onShowNode(diagnostic.nodeId ?? '')}>
                    Show step
                  </button>
                )}
              </p>
              <p className="text-muted">{diagnostic.detail}</p>
              <code className="font-mono text-xs text-faint">{diagnostic.code}</code>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
