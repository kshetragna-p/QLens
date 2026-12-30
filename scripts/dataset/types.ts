import type { DatasetSize } from './generator/generate.js';

export const ENGINES = ['postgres', 'mongodb'] as const;
export type Engine = (typeof ENGINES)[number];

export interface DatasetRequest {
  /** "small", "medium", "large", or a name of your own for a custom size. */
  sizeName: string;
  size: DatasetSize;
  seed: number;
}

export interface DatasetReport {
  /** The most recent load, or undefined if nothing was ever loaded. */
  load: { size: string; seed: number; loadedAt: Date } | undefined;
  /** Empty after a reset. */
  tables: {
    name: string;
    exactRows: number;
    /** What the database itself assumes, without counting. */
    estimatedRows: number | null;
    totalBytes: number;
    indexes: string[];
    /** Changes if any value in the table changes. Does not depend on row order. */
    fingerprint: string;
  }[];
  checks: { name: string; violations: number }[];
}

/** What each engine must be able to do with the demo dataset. */
export interface DatasetManager {
  seed(request: DatasetRequest): Promise<void>;
  /** Removes the dataset and every index added to it. Leaves QLens's own data alone. */
  reset(): Promise<void>;
  inspect(): Promise<DatasetReport>;
  close(): Promise<void>;
}
