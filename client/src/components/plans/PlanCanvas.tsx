import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  type Edge,
  type NodeChangeset,
  type NodeTypes,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useMemo, useRef } from 'react';
import type { ExecutionPlan, PlanNode } from '../../types/plan';
import { formatCount } from '../../utils/format';
import { edgeWidth, outputRows } from '../../utils/plan-format';
import { countDescendants, layoutTree, NODE_HEIGHT, NODE_WIDTH } from '../../utils/plan-layout';
import { PlanNodeCard, type PlanFlowNode } from './PlanNodeCard';

// Defined once, outside the component, as React Flow asks: a new object each render would
// remount every node.
const NODE_TYPES: NodeTypes = { plan: PlanNodeCard };

// Below this zoom the text on a node is too small to read, so a large plan is shown from
// its root at a readable size, and the rest is reached by panning.
const MIN_READABLE_ZOOM = 0.6;
const PADDING = 24;

interface PlanCanvasProps {
  plan: ExecutionPlan;
  selectedId: string | null;
  collapsed: ReadonlySet<string>;
  onSelect: (id: string | null) => void;
  onToggle: (id: string) => void;
}

export function PlanCanvas({ plan, selectedId, collapsed, onSelect, onToggle }: PlanCanvasProps) {
  const nodes: readonly PlanNode[] = plan.nodes;
  const wrapper = useRef<HTMLDivElement>(null);

  const { flowNodes, flowEdges } = useMemo(() => {
    const { positions, visible } = layoutTree(nodes, plan.rootId, collapsed);
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const flowNodes: PlanFlowNode[] = [];
    const flowEdges: Edge[] = [];

    for (const id of visible) {
      const node = byId.get(id);
      if (!node) continue;
      flowNodes.push({
        id,
        type: 'plan',
        position: positions.get(id) ?? { x: 0, y: 0 },
        // Known sizes let React Flow fit the view before it has measured anything.
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        selected: id === selectedId,
        ariaLabel: `${node.operation}${node.target ? ` on ${node.target}` : ''}`,
        data: {
          node,
          descendants: countDescendants(nodes, id),
          collapsed: collapsed.has(id),
          onToggle,
        },
      });
      if (node.parentId && positions.has(node.parentId)) flowEdges.push(edgeFor(node, plan.mode));
    }
    return { flowNodes, flowEdges };
  }, [nodes, plan.rootId, plan.mode, collapsed, selectedId, onToggle]);

  function handleNodesChange(changes: NodeChangeset<PlanFlowNode>) {
    // Positions are fixed by the layout, so only selection changes matter. These come from
    // clicks and from the keyboard alike.
    const selected = changes.getByType('select').find((change) => change.selected);
    if (selected) onSelect(selected.id);
  }

  function showFromRoot(instance: ReactFlowInstance<PlanFlowNode>) {
    const box = wrapper.current?.getBoundingClientRect();
    const root = flowNodes[0];
    if (!box || !root || box.width === 0) return;
    const xs = flowNodes.map(({ position }) => position.x);
    const ys = flowNodes.map(({ position }) => position.y);
    const minX = Math.min(...xs);
    const width = Math.max(...xs) + NODE_WIDTH - minX;
    const height = Math.max(...ys) + NODE_HEIGHT;
    const fit = Math.min((box.width - 2 * PADDING) / width, (box.height - 2 * PADDING) / height);
    const zoom = Math.min(1, Math.max(MIN_READABLE_ZOOM, fit));

    const fitsAcross = width * zoom <= box.width - 2 * PADDING;
    const x = fitsAcross
      ? (box.width - width * zoom) / 2 - minX * zoom
      : box.width / 2 - (root.position.x + NODE_WIDTH / 2) * zoom;
    const y = height * zoom <= box.height - 2 * PADDING ? (box.height - height * zoom) / 2 : PADDING;
    void instance.setViewport({ x, y, zoom });
  }

  return (
    <div ref={wrapper} className="@container h-full w-full">
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={NODE_TYPES}
        onNodesChange={handleNodesChange}
        onPaneClick={() => onSelect(null)}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable={false}
        minZoom={0.1}
        maxZoom={2}
        onInit={showFromRoot}
        aria-label="Execution plan"
      >
        <Background gap={24} />
        <Controls showInteractive={false} />
        <MiniMap
          style={{ width: 150, height: 100 }}
          // In a narrow or short panel the overview would cover the plan itself.
          className="@max-[640px]:hidden"
          pannable
          zoomable
          ariaLabel="Overview of the plan"
          nodeColor={(item) =>
            (item as PlanFlowNode).data.node.diagnostics.some(({ severity }) => severity === 'warning')
              ? 'var(--color-warn)'
              : 'var(--color-line)'
          }
        />
      </ReactFlow>
    </div>
  );
}

function edgeFor(node: PlanNode, mode: ExecutionPlan['mode']): Edge {
  const rows = outputRows(node);
  const noun = node.engine === 'postgres' ? 'rows' : 'docs';
  const label = rows === null ? undefined : `${mode === 'estimated' ? 'est. ' : ''}${formatCount(rows)} ${noun}`;
  return {
    id: `${node.id}->${node.parentId ?? ''}`,
    // Rows flow from the child up to its parent, so the arrow points at the parent.
    source: node.id,
    target: node.parentId ?? '',
    type: 'smoothstep',
    label,
    labelBgPadding: [4, 2],
    labelBgBorderRadius: 2,
    style: { strokeWidth: edgeWidth(rows) },
    markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
    // A dashed edge feeds a subplan or CTE, not the ordinary input of its parent.
    ...(node.role ? { style: { strokeWidth: edgeWidth(rows), strokeDasharray: '6 4' } } : {}),
  };
}
