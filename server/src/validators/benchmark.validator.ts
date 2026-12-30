import { z } from 'zod';
import { QUERY_LIMITS } from '../config/query-rules.js';
import { BENCHMARK_LIMITS } from '../services/benchmark.service.js';
import type { DatabaseEngine } from '../types/engine.js';
import { UnsupportedQueryError } from '../utils/app-error.js';
import { parseMongoCommand } from './mongo-command.validator.js';
import { checkSqlStatement } from './sql-statement.validator.js';

const jsonOnly = { error: 'Send a JSON object with Content-Type: application/json' };
const { warmupRuns, measuredRuns, timeoutMs } = BENCHMARK_LIMITS;
/** Lower case letters, digits, : _ and -. A trailing : selects every tag that starts with it. */
const tag = z.string().regex(/^[a-z0-9:_-]{1,100}$/, 'Use lower case letters, digits, : _ and -');
const count = (limits: { min: number; max: number; default: number }) => z.number().int().min(limits.min).max(limits.max).default(limits.default);

const startSchema = z
  .object(
    {
      engine: z.enum(['postgres', 'mongodb']),
      query: z.string().regex(/\S/, 'Enter a query').max(QUERY_LIMITS.maxQueryLength),
      measurement: z.enum(['database', 'application']).default('database'),
      warmupRuns: count(warmupRuns),
      measuredRuns: count(measuredRuns),
      timeoutMs: count(timeoutMs),
      dataset: z.enum(['small', 'medium', 'large']),
      tag: tag.optional(),
    },
    jsonOnly,
  )
  .strict();

const tagSchema = z.strictObject({ tag: tag.optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const deleteSchema = z.strictObject({ tag });
const engineSchema = z.object({ engine: z.enum(['postgres', 'mongodb']) });

const compareSchema = z.object({ beforeId: z.uuid(), afterId: z.uuid() }, jsonOnly).strict();
const idSchema = z.object({ id: z.uuid() });

export const parseBenchmarkStart = (body: unknown) => startSchema.parse(body);
export const parseBenchmarkCompare = (body: unknown) => compareSchema.parse(body);
export const parseBenchmarkId = (params: unknown) => idSchema.parse(params);
export const parseBenchmarkList = (query: unknown) => {
  const { tag: chosen, limit } = tagSchema.parse(query);
  return chosen ? { tag: chosen, limit } : { limit };
};
export const parseBenchmarkDelete = (query: unknown) => deleteSchema.parse(query);
export const parseBenchmarkEngine = (params: unknown) => engineSchema.parse(params);

/**
 * Checks the query before a benchmark starts, so a write or an invalid command is refused at
 * once with 422 instead of being accepted and failing in the background. The benchmark still
 * runs every check again on its own way through QueryService.
 */
export async function checkBenchmarkQuery(engine: DatabaseEngine, query: string): Promise<void> {
  if (engine === 'mongodb') {
    parseMongoCommand(query);
    return;
  }
  if ((await checkSqlStatement(query)) !== 'SELECT') {
    throw new UnsupportedQueryError('Only a SELECT can be benchmarked: QLens measures it with EXPLAIN ANALYZE.');
  }
}
