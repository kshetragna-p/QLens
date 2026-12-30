import { z } from 'zod';

const schemaQuerySchema = z.object({
  /** "exact" counts every row, which takes time on large tables, so it must be asked for. */
  counts: z.enum(['estimated', 'exact']).default('estimated'),
});

export function parseSchemaQuery(query: unknown) {
  return schemaQuerySchema.parse(query);
}
