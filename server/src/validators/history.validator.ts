import { z } from 'zod';
import { QUERY_LIMITS } from '../config/query-rules.js';

const engine = z.enum(['postgres', 'mongodb']);

const listSchema = z.strictObject({
  engine: engine.optional(),
  action: z.enum(['run', 'explain', 'advise', 'benchmark']).optional(),
  status: z.enum(['succeeded', 'failed', 'cancelled']).optional(),
  search: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

const clearSchema = z.strictObject({ engine: engine.optional() });
const idSchema = z.object({ id: z.uuid() });
const savedIdSchema = z.object({ id: z.coerce.number().int().positive() });

const saveSchema = z.strictObject({
  name: z.string().trim().min(1, 'Enter a name').max(120),
  engine,
  query: z.string().regex(/\S/, 'Enter a query').max(QUERY_LIMITS.maxQueryLength),
});

export const parseHistoryList = (query: unknown) => {
  const { engine: chosen, action, status, search, limit, offset } = listSchema.parse(query);
  return { limit, offset, ...(chosen ? { engine: chosen } : {}), ...(action ? { action } : {}), ...(status ? { status } : {}), ...(search ? { search } : {}) };
};
export const parseHistoryClear = (query: unknown) => clearSchema.parse(query);
export const parseHistoryId = (params: unknown) => idSchema.parse(params);
export const parseSavedQueryId = (params: unknown) => savedIdSchema.parse(params);
export const parseSavedQuery = (body: unknown) => saveSchema.parse(body);
export const parseSavedList = (query: unknown) => clearSchema.parse(query);
