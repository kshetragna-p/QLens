import type { Request, Response } from 'express';
import { getSupportedOperations } from '../services/operations.service.js';
import type { AdvisorService } from '../services/advisor.service.js';
import type { HistoryService } from '../services/history.service.js';
import type { QueryService } from '../services/query.service.js';
import type { SchemaService } from '../services/schema.service.js';
import { parseAdviseBody } from '../validators/advisor.validator.js';
import { parseEngineParams } from '../validators/engine.validator.js';
import { parseExplainBody } from '../validators/explain.validator.js';
import { parseQueryBody } from '../validators/query.validator.js';
import { parseSchemaQuery } from '../validators/schema.validator.js';

export function createDatabaseController(
  queryService: QueryService,
  schemaService: SchemaService,
  advisorService: AdvisorService,
  history: HistoryService,
) {
  return {
    getSchema: async (req: Request, res: Response): Promise<void> => {
      const { engine } = parseEngineParams(req.params);
      const { counts } = parseSchemaQuery(req.query);
      res.json(await schemaService.getSchema(engine, counts === 'exact'));
    },

    getOperations: (req: Request, res: Response): void => {
      const { engine } = parseEngineParams(req.params);
      res.json(getSupportedOperations(engine));
    },

    explainQuery: async (req: Request, res: Response): Promise<void> => {
      const { engine } = parseEngineParams(req.params);
      const { query, mode, timeoutMs } = parseExplainBody(req.body);
      res.json(await history.track(engine, 'explain', mode, query, () => queryService.explain(engine, query, mode, timeoutMs)));
    },

    adviseQuery: async (req: Request, res: Response): Promise<void> => {
      const { engine } = parseEngineParams(req.params);
      const { query, mode, timeoutMs } = parseAdviseBody(req.body);
      res.json(await history.track(engine, 'advise', mode, query, () => advisorService.advise(engine, query, mode, timeoutMs)));
    },

    runQuery: async (req: Request, res: Response): Promise<void> => {
      const { engine } = parseEngineParams(req.params);
      const { query, ...limits } = parseQueryBody(req.body);
      res.json(await history.track(engine, 'run', null, query, () => queryService.run(engine, query, limits)));
    },
  };
}
