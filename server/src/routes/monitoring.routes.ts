import { Router } from 'express';
import { createMonitoringController } from '../controllers/monitoring.controller.js';
import type { MonitoringService } from '../services/monitoring.service.js';

export function createMonitoringRouter(monitoringService: MonitoringService): Router {
  const controller = createMonitoringController(monitoringService);
  const router = Router();
  router.get('/:engine', controller.report);
  return router;
}
