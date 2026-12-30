import type { Request, Response } from 'express';
import { BENCHMARK_LIMITS, type BenchmarkService } from '../services/benchmark.service.js';
import {
  parseBenchmarkCompare,
  parseBenchmarkDelete,
  parseBenchmarkEngine,
  parseBenchmarkId,
  parseBenchmarkList,
  checkBenchmarkQuery,
  parseBenchmarkStart,
} from '../validators/benchmark.validator.js';

export function createBenchmarkController(benchmarkService: BenchmarkService) {
  return {
    limits: (_req: Request, res: Response): void => {
      res.json(BENCHMARK_LIMITS);
    },
    list: async (req: Request, res: Response): Promise<void> => {
      res.json(await benchmarkService.list(parseBenchmarkList(req.query)));
    },
    deleteTagged: async (req: Request, res: Response): Promise<void> => {
      res.json({ deleted: await benchmarkService.deleteTagged(parseBenchmarkDelete(req.query).tag) });
    },
    dataset: async (req: Request, res: Response): Promise<void> => {
      res.json(await benchmarkService.dataset(parseBenchmarkEngine(req.params).engine));
    },
    start: async (req: Request, res: Response): Promise<void> => {
      const config = parseBenchmarkStart(req.body);
      await checkBenchmarkQuery(config.engine, config.query);
      // 202: accepted and running. Poll GET /api/benchmarks/:id.
      res.status(202).json(benchmarkService.start(config));
    },
    get: async (req: Request, res: Response): Promise<void> => {
      res.json(await benchmarkService.find(parseBenchmarkId(req.params).id));
    },
    cancel: (req: Request, res: Response): void => {
      res.json(benchmarkService.cancel(parseBenchmarkId(req.params).id));
    },
    compare: async (req: Request, res: Response): Promise<void> => {
      const { beforeId, afterId } = parseBenchmarkCompare(req.body);
      res.json(await benchmarkService.compare(beforeId, afterId));
    },
  };
}
