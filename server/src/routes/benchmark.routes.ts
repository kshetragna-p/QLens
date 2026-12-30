import { Router } from 'express';
import { createBenchmarkController } from '../controllers/benchmark.controller.js';
import type { BenchmarkService } from '../services/benchmark.service.js';

export function createBenchmarkRouter(benchmarkService: BenchmarkService): Router {
  const controller = createBenchmarkController(benchmarkService);
  const router = Router();
  router.get('/', controller.list);
  router.get('/limits', controller.limits);
  router.delete('/', controller.deleteTagged);
  router.get('/dataset/:engine', controller.dataset);
  router.post('/', controller.start);
  router.post('/compare', controller.compare);
  router.get('/:id', controller.get);
  router.post('/:id/cancel', controller.cancel);
  return router;
}
