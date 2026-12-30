import type { PlanNode, PostgresPlanNode } from '../types/plan';
import { formatCount } from './format';

/** Plan times are often fractions of a millisecond, so they keep more digits than latencies. */
export function formatPlanTime(ms: number): string {
  if (ms === 0) return '0 ms';
  if (ms < 1) return `${ms.toFixed(3)} ms`;
  if (ms < 100) return `${ms.toFixed(2)} ms`;
  return `${formatCount(ms)} ms`;
}

/** PostgreSQL's cost units, printed as EXPLAIN prints them. They are not milliseconds. */
export function formatCost(cost: number): string {
  return cost.toFixed(2);
}

export function formatShare(share: number): string {
  if (share > 0 && share < 0.01) return 'under 1%';
  return `${Math.round(share * 100)}%`;
}

export function plural(count: number, noun: string, many = `${noun}s`): string {
  return `${formatCount(count)} ${count === 1 ? noun : many}`;
}

/** The rows a node passes to its parent, which is what its edge carries. */
export function outputRows(node: PlanNode): number | null {
  if (node.engine === 'postgres') return node.actual ? node.actual.totalRows : node.estimate.rows;
  return node.stats?.nReturned ?? null;
}

/** Edges get thicker as more rows flow through them, on a log scale so that small flows stay visible. */
export function edgeWidth(rows: number | null): number {
  if (rows === null) return 1.5;
  return Math.min(8, 1.5 + Math.log10(rows + 1) * 1.1);
}

/** A node that never ran in an actual plan, such as the inner side of a join with no outer rows. */
export function neverExecuted(node: PlanNode): boolean {
  return node.engine === 'postgres' && node.actual?.loops === 0;
}

/** At most two short lines for a node card. The inspector shows everything. */
export function headlineMetrics(node: PlanNode): string[] {
  if (node.engine === 'postgres') return postgresHeadline(node);
  const stats = node.stats;
  if (!stats) {
    const fact = node.facts[0];
    return fact ? [`${fact.label}: ${fact.value}`] : [];
  }
  const lines: string[] = [];
  if (stats.nReturned !== null) lines.push(`${plural(stats.nReturned, 'document')} returned`);
  const examined = [
    stats.docsExamined && `${formatCount(stats.docsExamined)} docs`,
    stats.keysExamined && `${formatCount(stats.keysExamined)} keys`,
  ].filter(Boolean);
  if (examined.length > 0) lines.push(`Examined ${examined.join(', ')}`);
  else if (stats.executionTimeMillisEstimate !== null) lines.push(`About ${stats.executionTimeMillisEstimate} ms`);
  return lines;
}

function postgresHeadline({ estimate, actual }: PostgresPlanNode): string[] {
  if (!actual) {
    return [
      `Cost ${formatCost(estimate.startupCost)} to ${formatCost(estimate.totalCost)}`,
      `${plural(estimate.rows, 'row')} estimated`,
    ];
  }
  if (actual.loops === 0) return ['Never executed'];
  const loops = actual.loops > 1 && actual.parallelProcesses === null ? ` over ${plural(actual.loops, 'loop')}` : '';
  return [
    `${formatPlanTime(actual.selfTimeMs)} own, ${formatPlanTime(actual.inclusiveTimeMs)} total`,
    `${plural(actual.totalRows, 'row')}${loops}, est. ${formatCount(estimate.rows * actual.loops)}`,
  ];
}
