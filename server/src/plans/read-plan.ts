import type { DatabaseEngine } from '../types/engine.js';
import type { ExecutionPlan, PlanMode } from '../types/plan.js';
import { logger } from '../utils/logger.js';
import { parseMongoPlan } from './mongodb-plan-parser.js';
import { parsePostgresPlan } from './postgres-plan-parser.js';
import { unreadablePlan } from './unreadable-plan.js';

/**
 * Explain output varies between versions and query shapes. If it cannot be read, the raw
 * output is still returned, so a gap in a parser never hides what the database said.
 */
export function readPlan(engine: DatabaseEngine, raw: unknown, mode: PlanMode): ExecutionPlan {
  try {
    return engine === 'postgres' ? parsePostgresPlan(raw, mode) : parseMongoPlan(raw, mode);
  } catch (error) {
    logger.warn('Plan could not be read', { engine, reason: String(error) });
    return unreadablePlan(engine, raw, mode);
  }
}
