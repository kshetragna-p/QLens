import type pg from 'pg';
import type { PostgresTable } from '../../types/schema.js';

/**
 * Reads the system catalogs instead of information_schema, which knows nothing about
 * indexes, sizes or row estimates. Only tables the role can read are listed.
 *
 * Each table arrives as one row with its columns, keys and indexes nested as JSON. Separate
 * joined lists would multiply together: 7 columns and 3 indexes would give 21 rows.
 */
const TABLES_QUERY = `
  SELECT
    n.nspname AS "schema",
    c.relname AS "name",
    c.oid::regclass::text AS "reference",
    json_build_object(
      -- reltuples is -1 until the table is first analysed.
      'estimated', CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END,
      'exact', NULL
    ) AS "rowCount",
    pg_total_relation_size(c.oid)::float8 AS "totalBytes",
    (
      SELECT coalesce(json_agg(json_build_object(
        'name', a.attname,
        'type', format_type(a.atttypid, a.atttypmod),
        'nullable', NOT a.attnotnull
      ) ORDER BY a.attnum), '[]')
      FROM pg_attribute a
      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    ) AS "columns",
    (
      SELECT coalesce(json_agg(a.attname ORDER BY key.position), '[]')
      FROM pg_constraint pk
      CROSS JOIN LATERAL unnest(pk.conkey) WITH ORDINALITY AS key (attnum, position)
      JOIN pg_attribute a ON a.attrelid = pk.conrelid AND a.attnum = key.attnum
      WHERE pk.conrelid = c.oid AND pk.contype = 'p'
    ) AS "primaryKey",
    (
      SELECT coalesce(json_agg(json_build_object(
        'name', fk.conname,
        'columns', (
          SELECT json_agg(a.attname ORDER BY key.position)
          FROM unnest(fk.conkey) WITH ORDINALITY AS key (attnum, position)
          JOIN pg_attribute a ON a.attrelid = fk.conrelid AND a.attnum = key.attnum
        ),
        'referencedTable', fk.confrelid::regclass::text,
        'referencedColumns', (
          SELECT json_agg(a.attname ORDER BY key.position)
          FROM unnest(fk.confkey) WITH ORDINALITY AS key (attnum, position)
          JOIN pg_attribute a ON a.attrelid = fk.confrelid AND a.attnum = key.attnum
        ),
        'onDelete', CASE fk.confdeltype
          WHEN 'a' THEN 'no action' WHEN 'r' THEN 'restrict' WHEN 'c' THEN 'cascade'
          WHEN 'n' THEN 'set null' WHEN 'd' THEN 'set default'
        END
      ) ORDER BY fk.conname), '[]')
      FROM pg_constraint fk
      WHERE fk.conrelid = c.oid AND fk.contype = 'f'
    ) AS "foreignKeys",
    (
      SELECT coalesce(json_agg(json_build_object(
        'name', ic.relname,
        'definition', pg_get_indexdef(i.indexrelid),
        'unique', i.indisunique,
        'primary', i.indisprimary,
        'sizeBytes', pg_relation_size(i.indexrelid),
        'method', am.amname,
        -- indkey holds 0 for an expression. indoption bit 1 means DESC.
        'keyColumns', (
          SELECT json_agg(json_build_object(
            'column', CASE WHEN i.indkey[k - 1] = 0 THEN NULL ELSE (
              SELECT a.attname FROM pg_attribute a WHERE a.attrelid = i.indrelid AND a.attnum = i.indkey[k - 1]
            ) END,
            'definition', pg_get_indexdef(i.indexrelid, k, true),
            'descending', (i.indoption[k - 1] & 1) = 1
          ) ORDER BY k)
          FROM generate_series(1, i.indnkeyatts) AS k
        ),
        'includeColumns', (
          SELECT coalesce(json_agg(pg_get_indexdef(i.indexrelid, k, true) ORDER BY k), '[]')
          FROM generate_series(i.indnkeyatts + 1, i.indnatts) AS k
        ),
        'partial', i.indpred IS NOT NULL,
        'valid', i.indisvalid,
        'constraint', EXISTS (
          SELECT 1 FROM pg_constraint con
          WHERE con.conindid = i.indexrelid AND con.conrelid = i.indrelid AND con.contype IN ('p', 'u', 'x')
        )
      ) ORDER BY i.indisprimary DESC, ic.relname), '[]')
      FROM pg_index i
      JOIN pg_class ic ON ic.oid = i.indexrelid
      JOIN pg_am am ON am.oid = ic.relam
      WHERE i.indrelid = c.oid
    ) AS "indexes"
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p')
    AND n.nspname NOT IN ('pg_catalog', 'information_schema')
    AND n.nspname NOT LIKE 'pg\\_toast%'
    AND has_table_privilege(c.oid, 'SELECT')
  ORDER BY n.nspname, c.relname
`;

/** Counting reads every row, so it is allowed more time than reading the catalogs. */
const COUNT_TIMEOUT_MS = 30_000;

export async function readPostgresTables(
  pool: pg.Pool | pg.ClientBase,
  options: { timeoutMs: number; countExactly: boolean },
): Promise<PostgresTable[]> {
  const query = { text: TABLES_QUERY, query_timeout: options.timeoutMs };
  const { rows: tables } = await pool.query<PostgresTable>(query);
  if (!options.countExactly || tables.length === 0) return tables;

  // One statement sees one moment in time, so the counts agree with each other.
  // `reference` comes from PostgreSQL itself, already quoted.
  const counts = tables.map(({ reference }) => `(SELECT count(*) FROM ${reference})::float8`);
  const { rows } = await pool.query<number[]>({
    text: `SELECT ${counts.join(', ')}`,
    rowMode: 'array',
    query_timeout: COUNT_TIMEOUT_MS,
  } as pg.QueryArrayConfig);
  return tables.map((table, index) => ({
    ...table,
    rowCount: { ...table.rowCount, exact: rows[0]?.[index] ?? null },
  }));
}
