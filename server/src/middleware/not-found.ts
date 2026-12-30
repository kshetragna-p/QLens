import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/app-error.js';

export function notFound(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, 'ROUTE_NOT_FOUND', `No route for ${req.method} ${req.path}`));
}
