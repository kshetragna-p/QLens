export interface Scenario {
  id: string;
  title: string;
  /** What to look for, in one or two sentences. */
  problem: string;
  /** SQL for PostgreSQL, or a command document in JSON for MongoDB. */
  query: string;
  /** Text that must appear in the plan straight after seeding. */
  before: string[];
  /** The index to try. Absent when no index can help. */
  index?: string;
  /** Text that must appear in the plan once that index exists. */
  after?: string[];
  /** Text that must no longer appear once that index exists. */
  gone?: string[];
}
