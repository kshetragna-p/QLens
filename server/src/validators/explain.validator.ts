import { z } from 'zod';
import { QUERY_LIMITS } from '../config/query-rules.js';

const { timeoutMs, maxQueryLength } = QUERY_LIMITS;

const explainBodySchema = z.strictObject(
  {
    query: z.string().regex(/\S/, 'Enter a query').max(maxQueryLength),
    mode: z.enum(['estimated', 'actual']).default('estimated'),
    timeoutMs: z.number().int().min(100).max(timeoutMs.max).default(timeoutMs.default),
  },
  { error: 'Send a JSON object with Content-Type: application/json' },
);

export function parseExplainBody(body: unknown) {
  return explainBodySchema.parse(body);
}
