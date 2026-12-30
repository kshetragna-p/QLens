/**
 * What the query engine accepts. The validators enforce these lists, and
 * GET /api/databases/:engine/operations returns them, so the two cannot disagree.
 */

export const QUERY_LIMITS = {
  maxRows: { default: 100, max: 1_000 },
  timeoutMs: { default: 10_000, max: 30_000 },
  maxQueryLength: 20_000,
  /** A result stops growing here, even if fewer than maxRows were read. */
  maxResultBytes: 5 * 1024 * 1024,
  /** Longer text values are shortened, so that one huge cell cannot freeze the browser. */
  maxValueLength: 2_000,
} as const;

/** Statement types as PostgreSQL's own parser names them. */
export const SQL_STATEMENTS: Record<string, string> = {
  SelectStmt: 'SELECT',
  ExplainStmt: 'EXPLAIN',
  VariableShowStmt: 'SHOW',
};

export const MONGO_COMMANDS = ['find', 'countDocuments', 'aggregate'] as const;

export const MONGO_FILTER_OPERATORS = [
  '$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin',
  '$and', '$or', '$nor', '$not',
  '$exists', '$type',
  '$regex', '$options', '$mod', '$expr',
  '$all', '$elemMatch', '$size',
  '$comment',
] as const;

export const MONGO_PIPELINE_STAGES = [
  '$match', '$project', '$set', '$addFields', '$unset', '$replaceRoot', '$replaceWith',
  '$group', '$count', '$sortByCount', '$bucket', '$bucketAuto', '$setWindowFields',
  '$sort', '$limit', '$skip', '$sample', '$unwind',
  '$lookup', '$graphLookup', '$unionWith', '$facet',
  '$densify', '$fill',
] as const;

/** Stages that save their output to a collection. */
export const MONGO_WRITE_STAGES = ['$out', '$merge'] as const;

/** Operators that run JavaScript inside MongoDB. */
export const MONGO_JAVASCRIPT_OPERATORS = ['$where', '$function', '$accumulator'] as const;
