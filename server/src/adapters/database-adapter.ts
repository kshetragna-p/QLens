import type { DatabaseEngine } from '../types/engine.js';
import type { DatabaseHealth } from '../types/health.js';

/**
 * The part of a database that is genuinely the same for every engine: can we reach it, and
 * can we let go of it. Queries and execution plans differ too much between SQL and MongoDB
 * to share an interface, so each adapter will expose its own methods for those.
 */
export interface DatabaseAdapter {
  readonly engine: DatabaseEngine;
  /** Contacts the database. Resolves with status "down" on failure instead of rejecting. */
  checkHealth(): Promise<DatabaseHealth>;
  /** Closes every pooled connection. Safe to call more than once. */
  close(): Promise<void>;
}
