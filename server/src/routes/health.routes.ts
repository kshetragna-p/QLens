import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller.js';
import type { HealthService } from '../services/health.service.js';

export function createHealthRouter(healthService: HealthService): Router {
  const controller = createHealthController(healthService);
  const router = Router();

  router.get('/', controller.getReport);
  router.get('/live', controller.getLiveness);
  router.get('/databases/:engine', controller.getDatabase);

  return router;
}
