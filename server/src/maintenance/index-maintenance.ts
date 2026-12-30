import type { IndexChange, IndexColumnSpec } from '../types/advisor.js';

/** The command recorded for an index that disappeared without QLens dropping it. */
export const REMOVED_OUTSIDE_QLENS = '-- Not run by QLens: the index no longer existed, so it was removed another way (for example by npm run db:seed).';

/** An index as the maintenance connection sees it, with what decides whether it may be dropped. */
export interface InspectedIndex {
  target: string;
  name: string;
  definition: string;
  primary: boolean;
  unique: boolean;
  /** A primary key, unique, exclusion or foreign key constraint depends on it. */
  usedByConstraint: boolean;
  /** PostgreSQL: the index comment. MongoDB: always null. */
  comment: string | null;
  /**
   * The key columns in order, or null when the index is something QLens never creates: an
   * expression, partial, sparse, non-B-tree or INCLUDE index. Compared with the change log,
   * so an index that replaced one QLens created is not mistaken for it.
   */
  columns: IndexColumnSpec[] | null;
}

export interface CreatePlan {
  target: string;
  name: string;
  columns: IndexColumnSpec[];
  command: string;
}

export interface DropPlan {
  target: string;
  name: string;
  columns: IndexColumnSpec[];
  command: string;
}

/**
 * The privileged side of the index controls. Implementations run only the commands that
 * QLens generated from validated specs, and record each change, successful or not.
 */
export interface IndexMaintenance {
  listIndexes(): Promise<InspectedIndex[]>;
  readChanges(limit: number): Promise<IndexChange[]>;
  /**
   * Each index whose last successful change in the log is its creation, keyed "target/name",
   * with the columns it was created on.
   */
  createdByQLens(): Promise<Map<string, IndexColumnSpec[]>>;
  /**
   * Adds a "drop" entry for an index the log says QLens created but that no longer exists,
   * because it was removed another way (reloading the dataset, a shell). Without it, an index
   * created later under the same name, outside QLens, would look like QLens's own.
   */
  recordRemoved(target: string, name: string, columns: IndexColumnSpec[]): Promise<void>;
  createIndex(plan: CreatePlan): Promise<IndexChange>;
  /** Checks again, in the same transaction where possible, that the index is not protected. */
  dropIndex(plan: DropPlan): Promise<IndexChange>;
  close(): Promise<void>;
}
