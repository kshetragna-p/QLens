import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { NextFunction, Request, Response } from 'express';
import { logger } from '../utils/logger.js';

/** Gives each request an ID, so an error shown to the user can be found in the log. */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const startedAt = performance.now();
  const requestId = randomUUID();
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  res.on('finish', () => {
    logger.info(`${req.method} ${req.originalUrl}`, {
      status: res.statusCode,
      durationMs: Math.round(performance.now() - startedAt),
      requestId,
    });
  });
  next();
}
