import { z } from 'zod';
import { QUERY_LIMITS } from '../config/query-rules.js';
import { MAX_INDEX_COLUMNS } from '../advisor/index-spec.js';

const { timeoutMs, maxQueryLength } = QUERY_LIMITS;
const jsonOnly = { error: 'Send a JSON object with Content-Type: application/json' };

const adviseBodySchema = z.strictObject(
  {
    query: z.string().regex(/\S/, 'Enter a query').max(maxQueryLength),
    // Measured row counts are the best evidence, so the advisor runs the query by default.
    mode: z.enum(['estimated', 'actual']).default('actual'),
    timeoutMs: z.number().int().min(100).max(timeoutMs.max).default(timeoutMs.default),
  },
  jsonOnly,
);

// Names are checked again, more strictly, by checkSpecShape and against the catalog.
const name = z.string().min(1).max(128);

const prepareBodySchema = z.discriminatedUnion(
  'action',
  [
    z.object({
      action: z.literal('create'),
      target: name,
      columns: z
        .array(z.object({ name, order: z.enum(['asc', 'desc']) }).strict())
        .min(1)
        .max(MAX_INDEX_COLUMNS),
    }).strict(),
    z.object({ action: z.literal('drop'), target: name, indexName: name }).strict(),
  ],
  jsonOnly,
);

const applyBodySchema = z.object({ confirmationToken: z.string().min(1).max(100) }).strict();

export const parseAdviseBody = (body: unknown) => adviseBodySchema.parse(body);
export const parsePrepareBody = (body: unknown) => prepareBodySchema.parse(body);
export const parseApplyBody = (body: unknown) => applyBodySchema.parse(body);
