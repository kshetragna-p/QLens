import { z } from 'zod';
import { QUERY_LIMITS } from '../config/query-rules.js';

const { maxRows, timeoutMs, maxQueryLength } = QUERY_LIMITS;

const queryBodySchema = z.strictObject(
  {
    // Checked for blanks but not trimmed: PostgreSQL reports error positions counted from the
    // start of this exact text, and the editor uses them to mark the mistake.
    query: z.string().regex(/\S/, 'Enter a query').max(maxQueryLength),
    maxRows: z.number().int().min(1).max(maxRows.max).default(maxRows.default),
    timeoutMs: z.number().int().min(100).max(timeoutMs.max).default(timeoutMs.default),
  },
  // express.json() leaves the body undefined for any other content type. Insisting on JSON
  // matters for security: browsers let other websites send forms here, but not JSON.
  { error: 'Send a JSON object with Content-Type: application/json' },
);

export type QueryBody = z.infer<typeof queryBodySchema>;

export function parseQueryBody(body: unknown): QueryBody {
  return queryBodySchema.parse(body);
}
