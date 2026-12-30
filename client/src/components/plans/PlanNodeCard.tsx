import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { PlanNode } from '../../types/plan';
import { CATEGORY_COLOURS, CATEGORY_NAMES, planCategory } from '../../utils/plan-category';
import { formatShare, headlineMetrics, neverExecuted } from '../../utils/plan-format';
import { NODE_HEIGHT, NODE_WIDTH } from '../../utils/plan-layout';

export interface PlanNodeData extends Record<string, unknown> {
  node: PlanNode;
  /** How many nodes are below this one, at any depth. */
  descendants: number;
  collapsed: boolean;
  onToggle: (id: string) => void;
}

export type PlanFlowNode = Node<PlanNodeData, 'plan'>;

/** One step of the plan. Data flows upwards: each node passes its rows to the node above. */
export function PlanNodeCard({ data, selected }: NodeProps<PlanFlowNode>) {
  const { node, descendants, collapsed, onToggle } = data;
  const warnings = node.diagnostics.filter(({ severity }) => severity === 'warning').length;
  const share = node.engine === 'postgres' ? node.actual?.selfShare : null;
  const subtitle = [node.role, node.target].filter(Boolean).join(': ');
  const category = planCategory(node);

  return (
    <div
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
      data-warning={warnings > 0 || undefined}
      data-selected={selected || undefined}
      data-category={category}
      className={`plan-node relative flex flex-col overflow-hidden rounded border bg-field py-2 pr-3 pb-1.5 pl-4 text-left text-[13px] ${neverExecuted(node) ? 'opacity-60' : ''}`}
    >
      {/* The kind of step: a coloured edge for data access, and its name in words for everything. */}
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1" style={{ background: CATEGORY_COLOURS[category] }} />
      <Handle type="source" position={Position.Top} isConnectable={false} className="plan-handle" />
      <div className="flex items-baseline gap-2">
        <p className="min-w-0 flex-1 truncate font-semibold" title={node.operation}>
          {node.operation}
        </p>
        <span className="shrink-0 text-[11px] text-faint">{CATEGORY_NAMES[category]}</span>
        {warnings > 0 && (
          <span className="shrink-0 rounded-sm bg-warn px-1.5 text-xs font-semibold text-page" title="Diagnostic signals on this step">
            {warnings} {warnings === 1 ? 'signal' : 'signals'}
          </span>
        )}
      </div>
      <p className="truncate text-xs text-muted" title={subtitle}>
        {subtitle || '\u00a0'}
      </p>
      <div className="mt-1 font-mono text-[11px] text-ink/85 tabular-nums">
        {headlineMetrics(node).map((line) => (
          <p key={line} className="truncate" title={line}>
            {line}
          </p>
        ))}
      </div>
      <div className="mt-auto flex items-center gap-2">
        {share !== null && share !== undefined ? (
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5"
            title="Share of the execution time spent in this node alone"
          >
            <div className="h-1.5 flex-1 rounded-full bg-line">
              <div className="h-full rounded-full bg-brand" style={{ width: `${Math.min(100, share * 100)}%` }} />
            </div>
            <span className="text-xs text-muted tabular-nums">{formatShare(share)}</span>
          </div>
        ) : (
          <span className="flex-1" />
        )}
        {descendants > 0 && (
          <button
            type="button"
            // nodrag and nopan stop React Flow from treating the click as a drag of the canvas.
            className="nodrag nopan cursor-pointer text-xs text-brand underline underline-offset-2"
            onClick={(event) => {
              event.stopPropagation();
              onToggle(node.id);
            }}
          >
            {collapsed ? `Show ${descendants} below` : 'Hide below'}
          </button>
        )}
      </div>
      <Handle type="target" position={Position.Bottom} isConnectable={false} className="plan-handle" />
    </div>
  );
}
