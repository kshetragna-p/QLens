import type { Request, Response } from 'express';
import type { HistoryService } from '../services/history.service.js';
import { parseHistoryClear, parseHistoryId, parseHistoryList, parseSavedList, parseSavedQuery, parseSavedQueryId } from '../validators/history.validator.js';

export function createHistoryController(history: HistoryService) {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      res.json(await history.list(parseHistoryList(req.query)));
    },
    get: async (req: Request, res: Response): Promise<void> => {
      res.json(await history.get(parseHistoryId(req.params).id));
    },
    plan: async (req: Request, res: Response): Promise<void> => {
      res.json(await history.plan(parseHistoryId(req.params).id));
    },
    delete: async (req: Request, res: Response): Promise<void> => {
      await history.delete(parseHistoryId(req.params).id);
      res.status(204).end();
    },
    clear: async (req: Request, res: Response): Promise<void> => {
      const { engine } = parseHistoryClear(req.query);
      res.json({ deleted: await history.clear(engine) });
    },
    listSaved: async (req: Request, res: Response): Promise<void> => {
      res.json(await history.listSaved(parseSavedList(req.query).engine));
    },
    save: async (req: Request, res: Response): Promise<void> => {
      res.status(201).json(await history.save(parseSavedQuery(req.body)));
    },
    deleteSaved: async (req: Request, res: Response): Promise<void> => {
      await history.deleteSaved(parseSavedQueryId(req.params).id);
      res.status(204).end();
    },
  };
}
