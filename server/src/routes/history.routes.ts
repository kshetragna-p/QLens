import { Router } from 'express';
import { createHistoryController } from '../controllers/history.controller.js';
import type { HistoryService } from '../services/history.service.js';

export function createHistoryRouter(historyService: HistoryService): Router {
  const controller = createHistoryController(historyService);
  const router = Router();
  router.get('/', controller.list);
  router.delete('/', controller.clear);
  router.get('/:id', controller.get);
  router.get('/:id/plan', controller.plan);
  router.delete('/:id', controller.delete);
  return router;
}

export function createSavedQueryRouter(historyService: HistoryService): Router {
  const controller = createHistoryController(historyService);
  const router = Router();
  router.get('/', controller.listSaved);
  router.post('/', controller.save);
  router.delete('/:id', controller.deleteSaved);
  return router;
}
