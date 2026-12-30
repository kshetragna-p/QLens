import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/app-error.js';

/** The names a browser uses for this computer. */
export const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Refuses requests addressed to any other host name. QLens has no sign-in and listens on
 * 127.0.0.1 only, but a website can point its own domain at 127.0.0.1 (DNS rebinding); the
 * browser then sends that domain in the Host header, which this check refuses.
 */
export function requireLocalHost(req: Request, _res: Response, next: NextFunction): void {
  const host = (req.headers.host ?? '').toLowerCase();
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  if (name && LOOPBACK_HOSTS.has(name)) return next();
  next(new AppError(403, 'FORBIDDEN_HOST', 'QLens answers only requests addressed to localhost or 127.0.0.1.'));
}

/**
 * Requests that change something must be JSON. Browsers let any website send a form or plain
 * text to localhost without asking, but not JSON, so this closes cross-site requests.
 */
export function requireJson(req: Request, _res: Response, next: NextFunction): void {
  if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') return next();
  if (req.is('application/json')) return next();
  next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send a JSON object with Content-Type: application/json.'));
}
