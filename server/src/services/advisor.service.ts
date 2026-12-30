import { adviseMongo } from '../advisor/mongodb-advisor.js';
import { analyzeMongoCommand } from '../advisor/mongodb-query-analysis.js';
import { advisePostgres, type AdvisorOutput } from '../advisor/postgres-advisor.js';
import { analyzePostgresQuery } from '../advisor/postgres-query-analysis.js';
import { DEMO_POSTGRES_SCHEMA, isDemoCollection } from '../config/demo-dataset.js';
import type { AdviceResult } from '../types/advisor.js';
import type { DatabaseEngine } from '../types/engine.js';
import type { PlanMode } from '../types/plan.js';
import { logger } from '../utils/logger.js';
import { parseMongoCommand } from '../validators/mongo-command.validator.js';
import type { QueryService } from './query.service.js';
import type { SchemaService } from './schema.service.js';

/**
 * Explains the query, reads the catalog, and applies the rules. The same validation and
 * limits as for any query apply, because the plan comes from QueryService.
 */
export class AdvisorService {
  constructor(
    private readonly queryService: Pick<QueryService, 'explain'>,
    private readonly schemaService: Pick<SchemaService, 'getSchema'>,
  ) {}

  async advise(engine: DatabaseEngine, query: string, mode: PlanMode, timeoutMs: number): Promise<AdviceResult> {
    const result = await this.queryService.explain(engine, query, mode, timeoutMs);
    const schema = await this.schemaService.getSchema(engine, false);
    let output: AdvisorOutput;

    if (result.plan.diagnostics.some(({ code }) => code === 'PLAN_UNREADABLE')) {
      output = { recommendations: [], notes: [{ ruleId: 'PLAN_UNREADABLE', target: null, title: 'The plan could not be read', detail: 'Without a readable plan there is no evidence to base a recommendation on.', nodeId: null }] };
    } else if (result.plan.engine === 'postgres' && schema.engine === 'postgres') {
      // Only the demo tables: the index controls cannot create indexes anywhere else.
      const tables = schema.tables.filter(({ schema: name }) => name === DEMO_POSTGRES_SCHEMA);
      output = advisePostgres(await analyzePostgresQuery(query, tables), result.plan);
    } else if (result.plan.engine === 'mongodb' && schema.engine === 'mongodb') {
      const shape = analyzeMongoCommand(parseMongoCommand(query));
      const collection = schema.collections.find(({ name }) => name === shape.collection && isDemoCollection(name));
      output = adviseMongo(shape, result.plan, collection);
    } else {
      output = { recommendations: [], notes: [] };
    }

    logger.info('Advice finished', { queryId: result.queryId, engine, mode, recommendations: output.recommendations.length, notes: output.notes.length });
    return { ...result, ...output };
  }
}
