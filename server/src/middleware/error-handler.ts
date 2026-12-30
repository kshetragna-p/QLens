import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { DatabaseErrorDetail, QueryExecution } from '../types/query.js';
import { AppError, QueryRejectedError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';

interface ErrorBody {
  code: string;
  message: string;
  details?: { path: string; message: string }[];
  database?: DatabaseErrorDetail;
  /** Which query failed and when. Present once a query was accepted for execution. */
  execution?: QueryExecution;
}

/** The only place that turns errors into responses. Every failure has the same JSON shape. */
export function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  // Part of the response is already sent, so only Express can end it, by closing the socket.
  if (res.headersSent) {
    next(error);
    return;
  }

  const requestId = String(res.locals.requestId);
  const { statusCode, body } = toResponse(error);

  // 503 and 504 are database conditions with a clear message. Only a bug needs a stack trace.
  if (statusCode === 500) {
    logger.error('Request failed', {
      requestId,
      error: error instanceof Error ? error.stack : String(error),
    });
  }
  res.status(statusCode).json({ error: { ...body, requestId } });
}

function toResponse(error: unknown): { statusCode: number; body: ErrorBody } {
  if (error instanceof AppError) {
    const body: ErrorBody = { code: error.code, message: error.message };
    if (error instanceof QueryRejectedError) body.database = error.database;
    if (error.execution) body.execution = error.execution;
    return { statusCode: error.statusCode, body };
  }

  if (error instanceof ZodError) {
    const details = error.issues.map(({ path, message }) => ({ path: path.join('.'), message }));
    return {
      statusCode: 400,
      body: { code: 'VALIDATION_ERROR', message: 'The request is not valid.', details },
    };
  }

  // Express sets a 4xx status on its own errors, such as a malformed URL or JSON body.
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return { statusCode: status, body: { code: 'BAD_REQUEST', message: 'The request could not be read.' } };
  }

  // Anything else is a bug. Log the detail, but do not reveal it to the client.
  return {
    statusCode: 500,
    body: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the server.' },
  };
}
