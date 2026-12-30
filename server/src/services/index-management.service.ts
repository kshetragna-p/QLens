import { randomBytes } from 'node:crypto';
import {
  checkSpecShape,
  columnWord,
  createCommandFor,
  indexNameFor,
  MANAGED_COMMENT,
  MANAGED_PREFIX,
  mongoDropCommand,
  postgresDropCommand,
  targetWord,
} from '../advisor/index-spec.js';
import { DEMO_POSTGRES_SCHEMA, isDemoCollection } from '../config/demo-dataset.js';
import type { IndexMaintenance, InspectedIndex } from '../maintenance/index-maintenance.js';
import { protectedMongoIndex } from '../maintenance/mongodb-maintenance.js';
import { protectedByCatalog } from '../maintenance/postgres-maintenance.js';
import type {
  AppliedChange,
  IndexColumnSpec,
  IndexOverview,
  IndexSpec,
  ListedIndex,
  PreparedChange,
} from '../types/advisor.js';
import type { DatabaseEngine } from '../types/engine.js';
import { AppError } from '../utils/app-error.js';
import { ExclusiveActivity } from '../utils/exclusive-activity.js';

const INDEX_CHANGE = 'an index change';
import { logger } from '../utils/logger.js';
import type { SchemaService } from './schema.service.js';

/** How long a prepared change waits for confirmation. */
export const CONFIRMATION_TTL_MS = 2 * 60_000;
const MAX_PENDING = 50;
const CHANGES_SHOWN = 50;

type Action = 'create' | 'drop';

interface Pending {
  engine: DatabaseEngine;
  action: Action;
  target: string;
  name: string;
  columns: IndexColumnSpec[];
  command: string;
  expiresAt: number;
}

interface ExistingIndex {
  name: string;
  keys: { name: string | null; descending: boolean }[];
}

const NOT_CREATED = 'QLens did not create this index. It was part of the dataset or was added another way, so the page leaves it alone.';
const REPLACED =
  'QLens once created an index with this name, but this one has different keys, so it was replaced outside QLens. The page leaves it alone.';

/** The name carries QLens's prefix, and the log's last successful change created it, on these same keys. */
function ownedByQLens(index: InspectedIndex, created: Map<string, IndexColumnSpec[]>): boolean {
  const logged = index.name.startsWith(MANAGED_PREFIX) ? created.get(`${index.target}/${index.name}`) : undefined;
  return logged !== undefined && sameColumns(index.columns, logged);
}

function sameColumns(actual: IndexColumnSpec[] | null, logged: readonly IndexColumnSpec[]): boolean {
  return actual !== null && actual.length === logged.length && actual.every((column, i) => column.name === logged[i]?.name && column.order === logged[i]?.order);
}

const NOT_CONFIGURED: Record<DatabaseEngine, string> = {
  postgres: 'Index controls are off: POSTGRES_MAINT_USER and POSTGRES_MAINT_PASSWORD are not set in .env. The advisor still works.',
  mongodb: 'Index controls are off: MONGO_MAINT_USER and MONGO_MAINT_PASSWORD are not set in .env. The advisor still works.',
};

/**
 * Creates and drops indexes on the demo dataset, in two steps. `prepare` validates a
 * structured request, generates the command, and returns it with a confirmation token.
 * Nothing runs until `apply` receives that token. No step accepts SQL or a MongoDB command.
 *
 * Only indexes that QLens itself created can be dropped: the name must carry its prefix,
 * the change log must record their creation with the same key columns, and the catalog must
 * show that no constraint depends on them. A logged index that no longer exists is recorded as
 * removed as soon as QLens notices, so a later index of the same name is never taken for it.
 */
export class IndexManagementService {
  private readonly pending = new Map<string, Pending>();
  private readonly busy = new Set<DatabaseEngine>();

  constructor(
    private readonly maintenance: Partial<Record<DatabaseEngine, IndexMaintenance>>,
    private readonly schemaService: Pick<SchemaService, 'getSchema'>,
    private readonly now: () => number = Date.now,
    /** Shared with benchmarks: an index change in the middle of one would spoil it. */
    private readonly activity = new ExclusiveActivity(),
  ) {}

  async overview(engine: DatabaseEngine): Promise<IndexOverview> {
    const maintenance = this.maintenance[engine];
    if (!maintenance) return { engine, controlsEnabled: false, controlsProblem: NOT_CONFIGURED[engine], indexes: [], changes: [] };
    try {
      const { indexes, created } = await this.ownership(engine, maintenance);
      const changes = await maintenance.readChanges(CHANGES_SHOWN);
      return {
        engine,
        controlsEnabled: true,
        controlsProblem: null,
        indexes: indexes.map((index) => ({ ...this.listed(engine, index, created) })),
        changes,
      };
    } catch (error) {
      // The advisor works without the controls, so a missing setup is reported, not thrown.
      if (error instanceof AppError && error.statusCode === 503) {
        return { engine, controlsEnabled: false, controlsProblem: error.message, indexes: [], changes: [] };
      }
      throw error;
    }
  }

  async prepareCreate(spec: IndexSpec): Promise<PreparedChange> {
    const { warnings } = await this.checkCreate(spec);
    const name = indexNameFor(spec);
    return this.remember({ engine: spec.engine, action: 'create', target: spec.target, name, columns: spec.columns, command: createCommandFor(spec) }, warnings);
  }

  async prepareDrop(engine: DatabaseEngine, target: string, name: string): Promise<PreparedChange> {
    await this.checkDrop(engine, target, name);
    const { indexes } = await this.describeTarget(engine, target);
    const columns: IndexColumnSpec[] = (indexes.find((index) => index.name === name)?.keys ?? []).map((key) => ({
      name: key.name ?? '(expression)',
      order: key.descending ? 'desc' : 'asc',
    }));
    const command = engine === 'postgres' ? postgresDropCommand(name) : mongoDropCommand(target, name);
    const warnings = ['Queries that use this index will go back to their previous plans.'];
    return this.remember({ engine, action: 'drop', target, name, columns, command }, warnings);
  }

  async apply(engine: DatabaseEngine, token: string): Promise<AppliedChange> {
    // Checked before the token is used up, so it still works once the benchmark is done.
    // A second index change is refused below, with its own message, as before Phase 6.
    if (this.activity.running && this.activity.running !== INDEX_CHANGE) this.activity.acquire(INDEX_CHANGE);
    const pending = this.pending.get(token);
    // Used once: a repeated or replayed request cannot run the change twice.
    this.pending.delete(token);
    if (!pending || pending.engine !== engine) {
      throw new AppError(400, 'CONFIRMATION_INVALID', 'This confirmation is unknown or was already used. Prepare the change again.');
    }
    if (pending.expiresAt < this.now()) {
      throw new AppError(400, 'CONFIRMATION_EXPIRED', 'This confirmation has expired. Prepare the change again.');
    }
    if (this.busy.has(engine)) {
      throw new AppError(409, 'INDEX_CHANGE_RUNNING', 'Another index change is running. Wait for it to finish, then prepare this one again.');
    }

    this.busy.add(engine);
    let release: () => void;
    try {
      release = this.activity.acquire(INDEX_CHANGE);
    } catch (error) {
      this.busy.delete(engine);
      throw error;
    }
    try {
      const maintenance = this.requireMaintenance(engine);
      // Checked again: something may have changed while the user read the confirmation.
      if (pending.action === 'create') {
        await this.checkCreate({ engine, target: pending.target, columns: pending.columns });
        const change = await maintenance.createIndex(pending);
        logger.info('Index created', { engine, index: pending.name, target: pending.target, durationMs: change.durationMs });
        return { change };
      }
      await this.checkDrop(engine, pending.target, pending.name);
      const change = await maintenance.dropIndex(pending);
      logger.info('Index dropped', { engine, index: pending.name, target: pending.target, durationMs: change.durationMs });
      return { change };
    } finally {
      release();
      this.busy.delete(engine);
    }
  }

  private remember(change: Omit<Pending, 'expiresAt'>, warnings: string[]): PreparedChange {
    const now = this.now();
    for (const [token, item] of this.pending) if (item.expiresAt < now) this.pending.delete(token);
    if (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value as string);

    const token = randomBytes(24).toString('base64url');
    const expiresAt = now + CONFIRMATION_TTL_MS;
    this.pending.set(token, { ...change, expiresAt });
    const { engine, action, target, name, command } = change;
    return { engine, action, target, indexName: name, command, confirmationToken: token, expiresAt: new Date(expiresAt).toISOString(), warnings };
  }

  private async checkCreate(spec: IndexSpec): Promise<{ warnings: string[] }> {
    checkSpecShape(spec);
    this.requireMaintenance(spec.engine);
    const { columns: known, indexes } = await this.describeTarget(spec.engine, spec.target);
    for (const { name } of spec.columns) {
      if (!known.has(name)) {
        throw new AppError(400, 'INVALID_INDEX', `${spec.target} has no ${columnWord(spec.engine)} called ${name}${spec.engine === 'mongodb' ? ' in the sampled documents' : ''}.`);
      }
    }

    const name = indexNameFor(spec);
    if (indexes.some((index) => index.name === name)) throw new AppError(409, 'INDEX_EXISTS', `${name} already exists.`);
    const same = indexes.find((index) => sameKeys(index, spec.columns));
    if (same) throw new AppError(409, 'INDEX_EXISTS', `${same.name} already has exactly these keys. Another index would only duplicate it.`);

    const warnings: string[] = [];
    const longer = indexes.find((index) => startsWith(index, spec.columns));
    if (longer) warnings.push(`${longer.name} already starts with these keys, so it can serve most queries this index would.`);
    warnings.push(
      spec.engine === 'postgres'
        ? `Building it reads all of ${spec.target}, and blocks writes to it until it finishes.`
        : `Building it reads all of ${spec.target}. MongoDB keeps the collection usable during most of the build.`,
      'Every later write to the indexed columns also updates the index.',
    );
    return { warnings };
  }

  private async checkDrop(engine: DatabaseEngine, target: string, name: string): Promise<InspectedIndex> {
    const maintenance = this.requireMaintenance(engine);
    const { indexes, created } = await this.ownership(engine, maintenance);
    const index = indexes.find((item) => item.target === target && item.name === name);
    if (!index) throw new AppError(404, 'INDEX_NOT_FOUND', `${target} has no index called ${name}.`);
    const reason = this.protectedReason(engine, index, created);
    if (reason) throw new AppError(403, 'INDEX_PROTECTED', reason);
    return index;
  }

  /**
   * The indexes, and which of them QLens created. An index the log says QLens created but that
   * is gone was removed another way (a dataset reload drops every index); that is recorded now,
   * so the log stops claiming it. If recording fails, the claim is still ignored for this call.
   */
  private async ownership(engine: DatabaseEngine, maintenance: IndexMaintenance): Promise<{ indexes: InspectedIndex[]; created: Map<string, IndexColumnSpec[]> }> {
    const [indexes, created] = await Promise.all([maintenance.listIndexes(), maintenance.createdByQLens()]);
    const present = new Set(indexes.map(({ target, name }) => `${target}/${name}`));
    for (const [key, columns] of created) {
      if (present.has(key)) continue;
      created.delete(key);
      // While QLens itself drops an index, it is gone before its drop is logged.
      if (this.busy.has(engine)) continue;
      const [target = '', name = ''] = key.split('/');
      await maintenance.recordRemoved(target, name, columns).catch((error: unknown) =>
        logger.warn('Could not record an index that was removed outside QLens', { index: name, reason: String(error) }),
      );
    }
    return { indexes, created };
  }

  private listed(engine: DatabaseEngine, index: InspectedIndex, created: Map<string, IndexColumnSpec[]>): ListedIndex {
    const protectedReason = this.protectedReason(engine, index, created);
    return {
      target: index.target,
      name: index.name,
      definition: index.definition,
      createdByQLens: ownedByQLens(index, created),
      protectedReason,
    };
  }

  private protectedReason(engine: DatabaseEngine, index: InspectedIndex, created: Map<string, IndexColumnSpec[]>): string | null {
    const fromCatalog = engine === 'postgres' ? protectedByCatalog(index) : protectedMongoIndex(index);
    if (fromCatalog) return fromCatalog;
    const logged = index.name.startsWith(MANAGED_PREFIX) ? created.get(`${index.target}/${index.name}`) : undefined;
    if (!logged) return NOT_CREATED;
    if (!sameColumns(index.columns, logged)) return REPLACED;
    if (engine === 'postgres' && index.comment !== MANAGED_COMMENT) return 'This index lacks the comment QLens writes on its indexes.';
    return null;
  }

  private requireMaintenance(engine: DatabaseEngine): IndexMaintenance {
    const maintenance = this.maintenance[engine];
    if (!maintenance) throw new AppError(503, 'INDEX_CONTROLS_DISABLED', NOT_CONFIGURED[engine]);
    return maintenance;
  }

  /** Columns and indexes of a demo table or collection, from the read-only schema reader. */
  private async describeTarget(engine: DatabaseEngine, target: string): Promise<{ columns: Set<string>; indexes: ExistingIndex[] }> {
    const schema = await this.schemaService.getSchema(engine, false);
    const unknown = () => new AppError(404, 'UNKNOWN_TARGET', `${target} is not a ${targetWord(engine)} of the demo dataset.`);
    if (schema.engine === 'postgres') {
      const table = schema.tables.find((item) => item.schema === DEMO_POSTGRES_SCHEMA && item.name === target);
      if (!table) throw unknown();
      return {
        columns: new Set(table.columns.map(({ name }) => name)),
        indexes: table.indexes.map(({ name, keyColumns }) => ({ name, keys: keyColumns.map(({ column, descending }) => ({ name: column, descending })) })),
      };
    }
    const collection = schema.collections.find((item) => item.name === target);
    if (!collection || !isDemoCollection(target)) throw unknown();
    return {
      // Sampled paths mark arrays as items[].productId. An index names it items.productId.
      columns: new Set(collection.fields.map(({ path }) => path.replaceAll('[]', ''))),
      indexes: collection.indexes.map(({ name, keys }) => ({
        name,
        keys: Object.entries(keys).map(([field, direction]) => ({ name: field, descending: direction === -1 })),
      })),
    };
  }
}

/** The same keys in the same order, with the same directions or all reversed. */
function sameKeys(index: ExistingIndex, columns: readonly IndexColumnSpec[]): boolean {
  return index.keys.length === columns.length && startsWith(index, columns);
}

function startsWith(index: ExistingIndex, columns: readonly IndexColumnSpec[]): boolean {
  if (index.keys.length < columns.length) return false;
  const flips = columns.map((column, position) => {
    const key = index.keys[position];
    return key?.name === column.name ? key.descending !== (column.order === 'desc') : null;
  });
  return flips.every((flip) => flip !== null && flip === flips[0]);
}
