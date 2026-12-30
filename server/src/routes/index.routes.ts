import { Router } from 'express';
import { createIndexController } from '../controllers/index.controller.js';
import type { IndexManagementService } from '../services/index-management.service.js';

/** Two steps for every change: prepare returns the command and a token, apply runs it. */
export function createIndexRouter(indexService: IndexManagementService): Router {
  const controller = createIndexController(indexService);
  const router = Router();
  router.get('/:engine', controller.overview);
  router.post('/:engine/prepare', controller.prepare);
  router.post('/:engine/apply', controller.apply);
  return router;
}
