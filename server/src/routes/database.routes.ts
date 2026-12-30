import { Router } from 'express';
import { createDatabaseController } from '../controllers/database.controller.js';
import type { AdvisorService } from '../services/advisor.service.js';
import type { HistoryService } from '../services/history.service.js';
import type { QueryService } from '../services/query.service.js';
import type { SchemaService } from '../services/schema.service.js';

export function createDatabaseRouter(
  queryService: QueryService,
  schemaService: SchemaService,
  advisorService: AdvisorService,
  historyService: HistoryService,
): Router {
  const controller = createDatabaseController(queryService, schemaService, advisorService, historyService);
  const router = Router();

  router.get('/:engine/schema', controller.getSchema);
  router.get('/:engine/operations', controller.getOperations);
  // POST although it only reads: a query can be longer than a URL allows, and URLs are logged.
  router.post('/:engine/query', controller.runQuery);
  router.post('/:engine/explain', controller.explainQuery);
  router.post('/:engine/advise', controller.adviseQuery);

  return router;
}
