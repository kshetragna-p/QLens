import type { DatabaseEngine } from '../types/engine.js';
import type { ExecutionPlan, PlanDiagnostic, PlanMode } from '../types/plan.js';

const NOTICE: PlanDiagnostic = {
  code: 'PLAN_UNREADABLE',
  severity: 'info',
  nodeId: null,
  title: 'QLens could not read this plan',
  detail: 'The database returned a plan in a form QLens does not recognise. Its complete output is in the raw JSON.',
};

/** A one-node plan that carries the raw output, for explain output the parsers cannot read. */
export function unreadablePlan(engine: DatabaseEngine, raw: unknown, mode: PlanMode): ExecutionPlan {
  const base = {
    id: '1',
    parentId: null,
    childIds: [],
    operation: 'Plan',
    target: null,
    relation: null,
    index: null,
    role: null,
    facts: [],
    diagnostics: [NOTICE],
    raw: {},
  };
  if (engine === 'postgres') {
    return {
      engine,
      mode,
      rootId: '1',
      diagnostics: [NOTICE],
      raw,
      nodes: [{ ...base, engine, estimate: { startupCost: 0, totalCost: 0, rows: 0, width: 0 }, actual: null, rowsRemoved: [], buffers: null }],
      summary: { planningTimeMs: null, executionTimeMs: null, totalCost: 0, estimatedRows: 0, actualRows: null, buffers: null, settings: [] },
    };
  }
  return {
    engine,
    mode,
    rootId: '1',
    diagnostics: [NOTICE],
    raw,
    nodes: [{ ...base, engine, layer: 'query', stats: null }],
    summary: {
      namespace: null,
      queryEngine: 'unknown',
      explainVersion: null,
      executionTimeMs: null,
      nReturned: null,
      totalDocsExamined: null,
      totalKeysExamined: null,
      rejectedPlans: 0,
      pipelineStages: 0,
    },
  };
}
