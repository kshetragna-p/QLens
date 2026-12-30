import type { Request, Response } from 'express';
import { z } from 'zod';
import type { MonitoringService } from '../services/monitoring.service.js';

const params = z.object({ engine: z.enum(['postgres', 'mongodb']) });
const query = z.strictObject({ window: z.enum(['15m', '1h', '6h', '24h']).default('1h') });

export function createMonitoringController(monitoring: MonitoringService) {
  return {
    report: async (req: Request, res: Response): Promise<void> => {
      const { engine } = params.parse(req.params);
      res.json(await monitoring.report(engine, query.parse(req.query).window));
    },
  };
}
