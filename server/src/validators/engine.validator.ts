import { z } from 'zod';
import { DATABASE_ENGINES } from '../types/engine.js';

const engineParamsSchema = z.object({ engine: z.enum(DATABASE_ENGINES) });

/** Throws a ZodError on bad input, which the error handler turns into a 400 response. */
export function parseEngineParams(params: unknown) {
  return engineParamsSchema.parse(params);
}
