import { describe, expect, it } from 'vitest';
import { countDescendants, layoutTree, NODE_WIDTH } from '../src/utils/plan-layout';

//        1
//      /   \
//    1.1    1.2
//   /   \
// 1.1.1 1.1.2
const tree = [
  { id: '1', childIds: ['1.1', '1.2'] },
  { id: '1.1', childIds: ['1.1.1', '1.1.2'] },
  { id: '1.1.1', childIds: [] },
  { id: '1.1.2', childIds: [] },
  { id: '1.2', childIds: [] },
];

const centre = (layout: ReturnType<typeof layoutTree>, id: string) =>
  (layout.positions.get(id)?.x ?? NaN) + NODE_WIDTH / 2;

describe('layoutTree', () => {
  it('puts parents above their children, centred over them', () => {
    const layout = layoutTree(tree, '1', new Set());
    expect(layout.visible).toEqual(['1', '1.1', '1.1.1', '1.1.2', '1.2']);
    expect(centre(layout, '1.1')).toBe((centre(layout, '1.1.1') + centre(layout, '1.1.2')) / 2);
    expect(centre(layout, '1')).toBe((centre(layout, '1.1') + centre(layout, '1.2')) / 2);
    expect(layout.positions.get('1')?.y).toBe(0);
    expect(layout.positions.get('1.1.1')?.y).toBeGreaterThan(layout.positions.get('1.1')?.y ?? 0);
  });

  it('never lets two nodes on one level overlap', () => {
    const layout = layoutTree(tree, '1', new Set());
    const byLevel = new Map<number, number[]>();
    for (const { x, y } of layout.positions.values())
      byLevel.set(
        y,
        [...(byLevel.get(y) ?? []), x].sort((a, b) => a - b),
      );
    for (const xs of byLevel.values()) {
      for (let index = 1; index < xs.length; index += 1)
        expect((xs[index] ?? 0) - (xs[index - 1] ?? 0)).toBeGreaterThanOrEqual(NODE_WIDTH);
    }
  });

  it('hides the subtree of a collapsed node and closes the gap', () => {
    const layout = layoutTree(tree, '1', new Set(['1.1']));
    expect(layout.visible).toEqual(['1', '1.1', '1.2']);
    expect(layout.positions.has('1.1.1')).toBe(false);
    expect((layout.positions.get('1.2')?.x ?? 0) - (layout.positions.get('1.1')?.x ?? 0)).toBeLessThan(NODE_WIDTH * 2);
  });

  it('copes with a single node and with a missing child', () => {
    expect(layoutTree([{ id: '1', childIds: ['gone'] }], '1', new Set()).visible).toEqual(['1']);
  });
});

describe('countDescendants', () => {
  it('counts every level below a node', () => {
    expect(countDescendants(tree, '1')).toBe(4);
    expect(countDescendants(tree, '1.1')).toBe(2);
    expect(countDescendants(tree, '1.2')).toBe(0);
  });
});
