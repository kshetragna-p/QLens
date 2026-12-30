/** The size every plan node is drawn at, so that the layout needs no measuring. */
export const NODE_WIDTH = 248;
export const NODE_HEIGHT = 112;
const GAP_X = 28;
const GAP_Y = 64;

interface TreeNode {
  id: string;
  childIds: string[];
}

export interface TreeLayout {
  /** Top-left corner of each visible node. */
  positions: Map<string, { x: number; y: number }>;
  /** Visible nodes, parents before their children. */
  visible: string[];
}

/**
 * Lays a plan out top-down, with the root at the top as both databases print it. Leaves
 * take the next free column, and a parent sits centred over its children, so subtrees never
 * overlap. The children of a collapsed node are left out.
 */
export function layoutTree(nodes: readonly TreeNode[], rootId: string, collapsed: ReadonlySet<string>): TreeLayout {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const positions = new Map<string, { x: number; y: number }>();
  const visible: string[] = [];
  let nextColumn = 0;

  // Returns the x of the node's centre.
  function place(id: string, depth: number): number {
    const node = byId.get(id);
    if (!node) return 0;
    visible.push(id);
    const children = collapsed.has(id) ? [] : node.childIds.filter((childId) => byId.has(childId));

    let centre: number;
    if (children.length === 0) {
      centre = nextColumn * (NODE_WIDTH + GAP_X) + NODE_WIDTH / 2;
      nextColumn += 1;
    } else {
      const centres = children.map((childId) => place(childId, depth + 1));
      centre = ((centres[0] ?? 0) + (centres.at(-1) ?? 0)) / 2;
    }
    positions.set(id, {
      x: centre - NODE_WIDTH / 2,
      y: depth * (NODE_HEIGHT + GAP_Y),
    });
    return centre;
  }

  place(rootId, 0);
  return { positions, visible };
}

/** How many nodes lie below this one, at any depth. */
export function countDescendants(nodes: readonly TreeNode[], id: string): number {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let count = 0;
  const pending = [...(byId.get(id)?.childIds ?? [])];
  while (pending.length > 0) {
    const next = byId.get(pending.pop() ?? '');
    if (!next) continue;
    count += 1;
    pending.push(...next.childIds);
  }
  return count;
}
