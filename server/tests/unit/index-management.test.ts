import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { MANAGED_COMMENT } from '../../src/advisor/index-spec.js';
import type { IndexMaintenance, InspectedIndex } from '../../src/maintenance/index-maintenance.js';
import { CONFIRMATION_TTL_MS, IndexManagementService } from '../../src/services/index-management.service.js';
import type { IndexChange, IndexColumnSpec } from '../../src/types/advisor.js';
import type { DatabaseSchema, PostgresIndex } from '../../src/types/schema.js';
import { AppError } from '../../src/utils/app-error.js';
import { postgresCase } from '../helpers/advisor-fixtures.js';
import { createTestApp } from '../helpers/create-test-app.js';

const inspected = (name: string, options: Partial<InspectedIndex> = {}): InspectedIndex => ({
  target: 'orders', name, definition: `CREATE INDEX ${name} ON shop.orders USING btree (customer_id)`,
  primary: false, unique: false, usedByConstraint: false, comment: null, columns: [{ name: 'customer_id', order: 'asc' }], ...options,
});
const CUSTOMER_ID: IndexColumnSpec[] = [{ name: 'customer_id', order: 'asc' }];
/** The change log's view: each index QLens created, with the columns it was created on. */
const log = (keys: string[], columns: IndexColumnSpec[] = CUSTOMER_ID) => new Map(keys.map((key) => [key, columns]));

function setup({ indexes = [] as InspectedIndex[], created = [] as string[], extraSchemaIndexes = [] as PostgresIndex[] } = {}) {
  const change = (action: 'create' | 'drop') => (plan: { name: string; target: string; command: string }): Promise<IndexChange> =>
    Promise.resolve({ id: '1', action, indexName: plan.name, target: plan.target, columns: [], command: plan.command, succeeded: true, errorMessage: null, durationMs: 4, changedAt: '' });
  const maintenance = {
    listIndexes: vi.fn(() => Promise.resolve([inspected('orders_pkey', { primary: true, usedByConstraint: true }), ...indexes])),
    createdByQLens: vi.fn(() => Promise.resolve(log(created))),
    recordRemoved: vi.fn(() => Promise.resolve()),
    readChanges: vi.fn(() => Promise.resolve([])),
    createIndex: vi.fn(change('create')),
    dropIndex: vi.fn(change('drop')),
    close: vi.fn(() => Promise.resolve()),
  } satisfies IndexMaintenance;

  const tables = postgresCase('scenario-selective-filter').tables.map((table) =>
    table.name === 'orders' ? { ...table, indexes: [...table.indexes, ...extraSchemaIndexes] } : table,
  );
  const schema: DatabaseSchema = { engine: 'postgres', tables };
  let now = 1_000_000;
  const service = new IndexManagementService({ postgres: maintenance }, { getSchema: () => Promise.resolve(schema) }, () => now);
  return { service, maintenance, advance: (ms: number) => (now += ms) };
}

const spec = { engine: 'postgres' as const, target: 'orders', columns: [{ name: 'customer_id', order: 'asc' as const }] };
const managed = (name: string) => inspected(name, { comment: MANAGED_COMMENT });
const code = (promise: Promise<unknown>) => promise.then(() => 'none', (error: unknown) => (error instanceof AppError ? error.code : String(error)));

describe('creating an index takes two steps', () => {
  it('prepare generates the command and runs nothing', async () => {
    const { service, maintenance } = setup();
    const prepared = await service.prepareCreate(spec);
    expect(prepared).toMatchObject({
      action: 'create',
      indexName: 'qlens_orders_customer_id_idx',
      command: 'CREATE INDEX "qlens_orders_customer_id_idx" ON "shop"."orders" USING btree ("customer_id")',
    });
    expect(prepared.confirmationToken).toMatch(/^[\w-]{32}$/);
    expect(prepared.warnings.join(' ')).toContain('blocks writes');
    expect(maintenance.createIndex).not.toHaveBeenCalled();
  });

  it('apply runs exactly the prepared command, once', async () => {
    const { service, maintenance } = setup();
    const { confirmationToken } = await service.prepareCreate(spec);
    await service.apply('postgres', confirmationToken);
    expect(maintenance.createIndex).toHaveBeenCalledWith(expect.objectContaining({ name: 'qlens_orders_customer_id_idx', command: expect.stringContaining('CREATE INDEX') as string }));
    expect(await code(service.apply('postgres', confirmationToken))).toBe('CONFIRMATION_INVALID');
    expect(maintenance.createIndex).toHaveBeenCalledTimes(1);
  });

  it('refuses an unknown, expired or other engine\u2019s token', async () => {
    const { service, advance } = setup();
    expect(await code(service.apply('postgres', 'made-up'))).toBe('CONFIRMATION_INVALID');
    expect(await code(service.prepareCreate(spec).then(({ confirmationToken }) => service.apply('mongodb', confirmationToken)))).toBe('CONFIRMATION_INVALID');
    const { confirmationToken } = await service.prepareCreate(spec);
    advance(CONFIRMATION_TTL_MS + 1);
    expect(await code(service.apply('postgres', confirmationToken))).toBe('CONFIRMATION_EXPIRED');
  });

  it('runs one change at a time per database', async () => {
    const { service, maintenance } = setup();
    let finish = () => undefined as void;
    maintenance.createIndex.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({} as IndexChange))));
    const first = await service.prepareCreate(spec);
    const second = await service.prepareCreate({ ...spec, columns: [{ name: 'status', order: 'asc' }] });
    const running = service.apply('postgres', first.confirmationToken);
    await vi.waitFor(() => expect(maintenance.createIndex).toHaveBeenCalled());
    expect(await code(service.apply('postgres', second.confirmationToken))).toBe('INDEX_CHANGE_RUNNING');
    finish();
    await running;
  });

  it.each([
    [{ ...spec, target: 'pg_class' }, 'UNKNOWN_TARGET'],
    [{ ...spec, target: 'dataset_loads' }, 'UNKNOWN_TARGET'],
    [{ ...spec, columns: [{ name: 'no_such_column', order: 'asc' as const }] }, 'INVALID_INDEX'],
    [{ ...spec, target: 'orders"; DROP TABLE orders; --' }, 'INVALID_INDEX'],
  ])('refuses %j', async (bad, expected) => {
    expect(await code(setup().service.prepareCreate(bad))).toBe(expected);
  });

  it('refuses an index whose keys already exist, in either direction', async () => {
    const existing: PostgresIndex = {
      name: 'by_customer', definition: '', unique: false, primary: false, sizeBytes: 0, method: 'btree', includeColumns: [], partial: false, valid: true, constraint: false,
      keyColumns: [{ column: 'customer_id', definition: 'customer_id', descending: true }],
    };
    const longer = { ...existing, name: 'by_customer_and_date', keyColumns: [...existing.keyColumns, { column: 'ordered_at', definition: 'ordered_at', descending: false }] };
    expect(await code(setup({ extraSchemaIndexes: [existing] }).service.prepareCreate(spec))).toBe('INDEX_EXISTS');
    // (customer_id DESC, ordered_at) read backwards is (customer_id, ordered_at DESC).
    const reversed = { ...spec, columns: [{ name: 'customer_id', order: 'asc' as const }, { name: 'ordered_at', order: 'desc' as const }] };
    expect(await code(setup({ extraSchemaIndexes: [longer] }).service.prepareCreate(reversed))).toBe('INDEX_EXISTS');
    // A shorter index than an existing one is allowed, with a warning.
    const prepared = await setup({ extraSchemaIndexes: [longer] }).service.prepareCreate(spec);
    expect(prepared.warnings[0]).toContain('by_customer_and_date already starts with these keys');
  });
});

describe('dropping an index', () => {
  it('is allowed for an index QLens created, recorded and marked', async () => {
    const { service, maintenance } = setup({ indexes: [managed('qlens_orders_customer_id_idx')], created: ['orders/qlens_orders_customer_id_idx'] });
    const prepared = await service.prepareDrop('postgres', 'orders', 'qlens_orders_customer_id_idx');
    expect(prepared.command).toBe('DROP INDEX "shop"."qlens_orders_customer_id_idx"');
    await service.apply('postgres', prepared.confirmationToken);
    expect(maintenance.dropIndex).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the primary key', [], [], 'orders_pkey', /primary key/],
    ['a unique index', [inspected('qlens_orders_email_idx', { unique: true, comment: MANAGED_COMMENT })], ['orders/qlens_orders_email_idx'], 'qlens_orders_email_idx', /unique/],
    ['an index a constraint uses', [inspected('qlens_x_idx', { usedByConstraint: true, comment: MANAGED_COMMENT })], ['orders/qlens_x_idx'], 'qlens_x_idx', /constraint/],
    ['an index from the dataset', [inspected('orders_status_idx')], [], 'orders_status_idx', /did not create/],
    ['a look-alike name with no record of creation', [managed('qlens_orders_fake_idx')], [], 'qlens_orders_fake_idx', /did not create/],
    ['a recorded index whose comment was changed', [inspected('qlens_orders_status_idx', { comment: 'mine' })], ['orders/qlens_orders_status_idx'], 'qlens_orders_status_idx', /comment/],
  ])('is refused for %s', async (_label, indexes, created, name, reason) => {
    const { service, maintenance } = setup({ indexes, created });
    await expect(service.prepareDrop('postgres', 'orders', name)).rejects.toThrow(reason);
    expect(maintenance.dropIndex).not.toHaveBeenCalled();
  });

  it('checks again at apply time', async () => {
    const { service, maintenance } = setup({ indexes: [managed('qlens_orders_customer_id_idx')], created: ['orders/qlens_orders_customer_id_idx'] });
    const prepared = await service.prepareDrop('postgres', 'orders', 'qlens_orders_customer_id_idx');
    maintenance.createdByQLens.mockResolvedValue(new Map());
    expect(await code(service.apply('postgres', prepared.confirmationToken))).toBe('INDEX_PROTECTED');
    expect(maintenance.dropIndex).not.toHaveBeenCalled();
  });
});

describe('stale ownership records', () => {
  // The log says QLens created qlens_status_1-style indexes that were later removed another way
  // (npm run db:seed drops every index). An index created outside QLens under that name must
  // never be dropped through QLens.
  it('records an index that is gone, and refuses one created under its name afterwards', async () => {
    const { service, maintenance } = setup({ created: ['orders/qlens_orders_customer_id_idx'] });
    // Gone: the log claims it, the catalog does not have it.
    expect((await service.overview('postgres')).indexes.map(({ name }) => name)).toEqual(['orders_pkey']);
    expect(maintenance.recordRemoved).toHaveBeenCalledWith('orders', 'qlens_orders_customer_id_idx', CUSTOMER_ID);

    // Then created outside QLens, with the same name, keys and even the comment. The log now
    // ends with the removal, as recordRemoved wrote it.
    maintenance.listIndexes.mockResolvedValue([managed('qlens_orders_customer_id_idx')]);
    maintenance.createdByQLens.mockResolvedValue(new Map());
    await expect(service.prepareDrop('postgres', 'orders', 'qlens_orders_customer_id_idx')).rejects.toThrow(/did not create/);
    expect(maintenance.dropIndex).not.toHaveBeenCalled();
  });

  it('records a missing index when a drop is prepared, before anything else', async () => {
    const { service, maintenance } = setup({ created: ['orders/qlens_orders_customer_id_idx'] });
    expect(await code(service.prepareDrop('postgres', 'orders', 'qlens_orders_customer_id_idx'))).toBe('INDEX_NOT_FOUND');
    expect(maintenance.recordRemoved).toHaveBeenCalledTimes(1);
  });

  it('refuses an index with a QLens name and a creation record whose keys differ from what QLens created', async () => {
    const replaced = managed('qlens_orders_customer_id_idx');
    const { service, maintenance } = setup({ indexes: [{ ...replaced, columns: [{ name: 'customer_id', order: 'desc' }] }], created: ['orders/qlens_orders_customer_id_idx'] });
    await expect(service.prepareDrop('postgres', 'orders', 'qlens_orders_customer_id_idx')).rejects.toThrow(/replaced outside QLens/);
    const overview = await service.overview('postgres');
    expect(overview.indexes.find(({ name }) => name === 'qlens_orders_customer_id_idx')).toMatchObject({ createdByQLens: false });
    expect(maintenance.recordRemoved).not.toHaveBeenCalled();
  });

  it('refuses an index whose keys are not plain columns, such as an expression or partial index', async () => {
    const { service } = setup({ indexes: [{ ...managed('qlens_orders_customer_id_idx'), columns: null }], created: ['orders/qlens_orders_customer_id_idx'] });
    await expect(service.prepareDrop('postgres', 'orders', 'qlens_orders_customer_id_idx')).rejects.toThrow(/replaced outside QLens/);
  });

  it('still lists the indexes when the removal cannot be recorded', async () => {
    const { service, maintenance } = setup({ created: ['orders/qlens_orders_gone_idx'] });
    maintenance.recordRemoved.mockRejectedValue(new Error('log unavailable'));
    expect((await service.overview('postgres')).controlsEnabled).toBe(true);
  });
});

describe('without a maintenance user', () => {
  const service = new IndexManagementService({}, { getSchema: () => Promise.reject(new Error('not needed')) });

  it('reports the controls as off, and refuses changes', async () => {
    expect(await service.overview('postgres')).toMatchObject({ controlsEnabled: false, controlsProblem: expect.stringContaining('POSTGRES_MAINT_USER') as string });
    expect(await code(service.prepareCreate(spec))).toBe('INDEX_CONTROLS_DISABLED');
  });

  it('reports a setup problem as controls off, not as an error', async () => {
    const { service: broken, maintenance } = setup();
    maintenance.listIndexes.mockRejectedValue(new AppError(503, 'INDEX_CONTROLS_NOT_READY', 'Run npm run db:seed once'));
    expect(await broken.overview('postgres')).toMatchObject({ controlsEnabled: false, controlsProblem: 'Run npm run db:seed once' });
  });
});

describe('the index API', () => {
  it('lists indexes with the reason each one is protected', async () => {
    const { service } = setup({ indexes: [managed('qlens_orders_customer_id_idx')], created: ['orders/qlens_orders_customer_id_idx'] });
    const response = await request(createTestApp({ indexService: service })).get('/api/indexes/postgres').expect(200);
    expect(response.body).toMatchObject({
      controlsEnabled: true,
      indexes: [
        { name: 'orders_pkey', createdByQLens: false, protectedReason: expect.stringContaining('primary key') as string },
        { name: 'qlens_orders_customer_id_idx', createdByQLens: true, protectedReason: null },
      ],
    });
  });

  it('takes a structured request and never a command', async () => {
    const app = createTestApp({ indexService: setup().service });
    await request(app).post('/api/indexes/postgres/prepare').send({ action: 'create', target: 'orders', columns: [{ name: 'customer_id', order: 'asc' }] }).expect(200);
    for (const body of [
      { action: 'create', target: 'orders', columns: [{ name: 'customer_id', order: 'asc' }], command: 'DROP TABLE orders' },
      { action: 'run', sql: 'DROP TABLE orders' },
      { action: 'create', target: 'orders', columns: [{ name: 'customer_id', order: 'asc', using: 'gin' }] },
      { action: 'drop', target: 'orders' },
    ]) {
      await request(app).post('/api/indexes/postgres/prepare').send(body).expect(400);
    }
  });

  it('applies only with a confirmation token', async () => {
    const { service, maintenance } = setup();
    const app = createTestApp({ indexService: service });
    await request(app).post('/api/indexes/postgres/apply').send({}).expect(400);
    await request(app).post('/api/indexes/postgres/apply').send({ confirmationToken: 'guess' }).expect(400);
    const prepared = await request(app).post('/api/indexes/postgres/prepare').send({ action: 'create', target: 'orders', columns: [{ name: 'customer_id', order: 'asc' }] });
    await request(app).post('/api/indexes/postgres/apply').send({ confirmationToken: (prepared.body as { confirmationToken: string }).confirmationToken }).expect(200);
    expect(maintenance.createIndex).toHaveBeenCalledTimes(1);
  });
});
