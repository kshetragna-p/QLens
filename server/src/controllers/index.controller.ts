import type { Request, Response } from 'express';
import type { IndexManagementService } from '../services/index-management.service.js';
import { parseApplyBody, parsePrepareBody } from '../validators/advisor.validator.js';
import { parseEngineParams } from '../validators/engine.validator.js';

export function createIndexController(indexService: IndexManagementService) {
  return {
    overview: async (req: Request, res: Response): Promise<void> => {
      const { engine } = parseEngineParams(req.params);
      res.json(await indexService.overview(engine));
    },

    prepare: async (req: Request, res: Response): Promise<void> => {
      const { engine } = parseEngineParams(req.params);
      const body = parsePrepareBody(req.body);
      res.json(
        body.action === 'create'
          ? await indexService.prepareCreate({ engine, target: body.target, columns: body.columns })
          : await indexService.prepareDrop(engine, body.target, body.indexName),
      );
    },

    apply: async (req: Request, res: Response): Promise<void> => {
      const { engine } = parseEngineParams(req.params);
      const { confirmationToken } = parseApplyBody(req.body);
      res.json(await indexService.apply(engine, confirmationToken));
    },
  };
}
