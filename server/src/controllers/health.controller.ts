import type { Request, Response } from 'express';
import type { HealthService } from '../services/health.service.js';
import { parseEngineParams } from '../validators/engine.validator.js';

const OK = 200;
const SERVICE_UNAVAILABLE = 503;

/** Translates between HTTP and the health service. Express 5 forwards rejected promises. */
export function createHealthController(healthService: HealthService) {
  return {
    getLiveness: (_req: Request, res: Response): void => {
      res.json({ status: 'ok', uptimeSeconds: Math.floor(process.uptime()) });
    },

    getReport: async (_req: Request, res: Response): Promise<void> => {
      const report = await healthService.checkAll();
      res.status(report.status === 'ok' ? OK : SERVICE_UNAVAILABLE).json(report);
    },

    getDatabase: async (req: Request, res: Response): Promise<void> => {
      const { engine } = parseEngineParams(req.params);
      const health = await healthService.checkDatabase(engine);
      res.status(health.status === 'up' ? OK : SERVICE_UNAVAILABLE).json(health);
    },
  };
}
