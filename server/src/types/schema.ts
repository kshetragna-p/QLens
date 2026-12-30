// The schema API contract. client/src/types/schema.ts mirrors this file.

export interface RowCount {
  /**
   * What the database assumes without counting. PostgreSQL: pg_class.reltuples, as of the
   * last ANALYZE, or null before the first. MongoDB: the counter in the collection's
   * metadata, which can be wrong after a crash.
   */
  estimated: number | null;
  /** The result of really counting, or null if it was not asked for. */
  exact: number | null;
}

export interface PostgresColumn {
  name: string;
  type: string;
  nullable: boolean;
}

export interface PostgresForeignKey {
  name: string;
  columns: string[];
  /** As PostgreSQL would write it here: without a schema if it is on the search path. */
  referencedTable: string;
  referencedColumns: string[];
  onDelete: 'no action' | 'restrict' | 'cascade' | 'set null' | 'set default';
}

export interface PostgresIndexKey {
  /** The column, or null when this key is an expression. */
  column: string | null;
  /** The column name or expression, as PostgreSQL writes it. */
  definition: string;
  descending: boolean;
}

export interface PostgresIndex {
  name: string;
  definition: string;
  unique: boolean;
  /** True for the index behind the primary key. */
  primary: boolean;
  sizeBytes: number;
  /** btree, hash, gin, gist and so on. */
  method: string;
  /** The searchable keys, in order. */
  keyColumns: PostgresIndexKey[];
  /** Columns stored in the index with INCLUDE, but not searchable. */
  includeColumns: string[];
  /** Has a WHERE clause, so it covers only some rows. */
  partial: boolean;
  /** False while a concurrent build is unfinished, or after it failed. */
  valid: boolean;
  /** Backs a primary key, unique or exclusion constraint. */
  constraint: boolean;
}

export interface PostgresTable {
  schema: string;
  name: string;
  /** How to write this table in a query, quoted and with its schema if needed. */
  reference: string;
  rowCount: RowCount;
  /** Table, indexes and TOAST storage together. */
  totalBytes: number;
  columns: PostgresColumn[];
  /** Column names in key order. Empty if the table has no primary key. */
  primaryKey: string[];
  foreignKeys: PostgresForeignKey[];
  indexes: PostgresIndex[];
}

export interface MongoField {
  /** Dotted path. Array elements are written as "items[]". */
  path: string;
  types: string[];
  /** Share of sampled documents that have this field, from 0 to 1. */
  presence: number;
}

export interface MongoIndex {
  name: string;
  /** Key pattern, for example { "customerId": 1, "createdAt": -1 }. */
  keys: Record<string, unknown>;
  unique: boolean;
  /** Has a partialFilterExpression, so it covers only some documents. */
  partial: boolean;
  /** Leaves out documents without the field. */
  sparse: boolean;
}

export interface MongoCollection {
  name: string;
  documentCount: RowCount;
  /** Compressed data on disk plus indexes. */
  totalBytes: number;
  /** MongoDB stores no schema, so fields are inferred from this many sampled documents. */
  sampledDocuments: number;
  fields: MongoField[];
  indexes: MongoIndex[];
}

export type DatabaseSchema =
  | { engine: 'postgres'; tables: PostgresTable[] }
  | { engine: 'mongodb'; collections: MongoCollection[] };
