import { describe, expect, it } from 'vitest';
import type { PostgresTable } from '../../src/types/schema.js';
import { advise } from '../helpers/advisor-fixtures.js';

// Every plan here is real output from PostgreSQL 16 on the small demo dataset, captured with
// the catalog metadata of the moment by tests/fixtures/advisor/capture-postgres.ts.

const summary = async (name: string, mode: 'actual' | 'estimated' = 'actual') => {
  const { recommendations, notes } = await advise(name, mode);
  return {
    recommended: recommendations.map(({ ruleId, target, columns }) => `${ruleId} ${target}(${columns.map(({ name, order }) => (order === 'desc' ? `${name} desc` : name)).join(', ')})`),
    notes: notes.map(({ ruleId }) => ruleId),
  };
};

describe.each(['actual', 'estimated'] as const)('the nine performance scenarios, from %s plans', (mode) => {
  it.each([
    ['selective-filter', ['PG_EQUALITY_FILTER orders(customer_id)']],
    ['rare-value', ['PG_EQUALITY_FILTER orders(status)']],
    ['range', ['PG_RANGE_FILTER orders(ordered_at)']],
    ['sort', ['PG_SORT_LIMIT orders(total_cents)']],
    ['compound', ['PG_FILTER_THEN_SORT orders(customer_id, ordered_at)']],
    ['join', ['PG_JOIN_COLUMN order_items(product_id)']],
    ['covering-aggregate', ['PG_RANGE_FILTER orders(ordered_at)']],
  ])('%s gets the index the scenario documents', async (scenario, expected) => {
    expect((await summary(`scenario-${scenario}`, mode)).recommended).toEqual(expected);
  });

  it('recommends nothing when 90% of the rows match', async () => {
    expect(await summary('scenario-unselective-filter', mode)).toEqual({ recommended: [], notes: ['PG_UNSELECTIVE_SCAN'] });
  });

  it('recommends nothing when every row is needed, and skips small tables', async () => {
    expect(await summary('scenario-full-aggregate', mode)).toEqual({ recommended: [], notes: ['PG_ALL_ROWS_NEEDED', 'PG_SMALL_TABLE', 'PG_SMALL_TABLE'] });
  });
});

describe('PostgreSQL rules', () => {
  it('extends an index when its rows are mostly thrown away by a filter', async () => {
    expect((await summary('extend-index')).recommended).toEqual(['PG_EXTEND_INDEX orders(status, ordered_at)']);
  });

  it('does not suggest PG_EXTEND_INDEX from estimates alone', async () => {
    expect((await summary('extend-index', 'estimated')).recommended).toEqual([]);
  });

  it('finds the join column from a hash join and from a nested loop', async () => {
    expect((await summary('hash-join-selective')).recommended).toEqual(['PG_JOIN_COLUMN order_items(product_id)']);
    expect((await summary('nested-loop-repeated')).recommended).toEqual(['PG_JOIN_COLUMN orders(customer_id)']);
  });

  it('does not index a sort without LIMIT', async () => {
    expect(await summary('sort-no-limit')).toEqual({ recommended: [], notes: ['PG_SORT_ALL_ROWS'] });
  });

  it('explains a filter that a plain index cannot serve', async () => {
    const { recommendations, notes } = await advise('not-indexable');
    expect(recommendations).toEqual([]);
    expect(notes[0]).toMatchObject({ ruleId: 'PG_NOT_INDEXABLE', target: 'customers' });
    expect(notes[0]?.detail).toContain('function');
  });

  it('recommends nothing once the index exists and is used', async () => {
    expect((await summary('covered-used')).recommended).toEqual([]);
  });

  it('does not recommend an index that exists but is not used', async () => {
    // fixture_status_idx exists. PostgreSQL ignores it for a value that 90% of rows have.
    expect(await summary('covered-unused')).toEqual({ recommended: [], notes: ['PG_UNSELECTIVE_SCAN'] });
  });

  it('reports an existing index that covers the recommendation, whatever its key order', async () => {
    const withIndex = (name: string, keys: string[]) => (tables: PostgresTable[]) =>
      tables.map((table) =>
        table.name !== 'orders'
          ? table
          : {
              ...table,
              indexes: [
                ...table.indexes,
                {
                  name, definition: '', unique: false, primary: false, sizeBytes: 0, method: 'btree', includeColumns: [],
                  partial: false, valid: true, constraint: false,
                  keyColumns: keys.map((column) => ({ column, definition: column, descending: false })),
                },
              ],
            },
      );
    // (customer_id, ordered_at) is covered by an index with the same leading columns and more.
    const covered = await advise('scenario-compound', 'actual', withIndex('by_customer_date_status', ['customer_id', 'ordered_at', 'status']));
    expect(covered.recommendations).toEqual([]);
    expect(covered.notes[0]).toMatchObject({ ruleId: 'PG_ALREADY_INDEXED' });
    expect(covered.notes[0]?.detail).toContain('ANALYZE');

    // (ordered_at, customer_id) has the wrong order for an equality and a sort.
    expect((await advise('scenario-compound', 'actual', withIndex('wrong_order', ['ordered_at', 'customer_id']))).recommendations).toHaveLength(1);

    // An index on customer_id alone is a prefix of the recommendation: it would become redundant.
    const prefix = await advise('scenario-compound', 'actual', withIndex('by_customer', ['customer_id']));
    expect(prefix.recommendations[0]?.supersedes).toEqual(['by_customer']);
    expect(prefix.recommendations[0]?.tradeoffs.at(-1)).toContain('by_customer would then be mostly redundant');
  });

  it('skips tables below the size limit', async () => {
    const tiny = (tables: PostgresTable[]) => tables.map((table) => ({ ...table, rowCount: { estimated: 500, exact: null } }));
    expect((await advise('scenario-selective-filter', 'actual', tiny)).notes.map(({ ruleId }) => ruleId)).toEqual(['PG_SMALL_TABLE']);
  });
});

describe('what a recommendation contains', () => {
  it('has every field, with evidence from the plan and the command QLens would run', async () => {
    const [recommendation] = (await advise('scenario-compound')).recommendations;
    expect(recommendation).toMatchObject({
      id: 'postgres:orders:customer_id,ordered_at',
      ruleId: 'PG_FILTER_THEN_SORT',
      engine: 'postgres',
      target: 'orders',
      indexName: 'qlens_orders_customer_id_ordered_at_idx',
      command: 'CREATE INDEX "qlens_orders_customer_id_ordered_at_idx" ON "shop"."orders" USING btree ("customer_id", "ordered_at")',
      spec: { engine: 'postgres', target: 'orders', columns: [{ name: 'customer_id', order: 'asc' }, { name: 'ordered_at', order: 'asc' }] },
      basis: 'measured',
      supersedes: [],
    });
    expect(recommendation?.columns.map(({ role }) => role)).toEqual(['equality', 'sort']);
    expect(recommendation?.evidence[0]).toEqual({ nodeId: expect.any(String) as string, text: 'Seq Scan on orders read 10,000 rows and kept 289 (2.9%), discarding 9,711 with its filter.' });
    for (const field of ['reason', 'benefits', 'tradeoffs', 'limitations'] as const) expect(recommendation?.[field].length).toBeGreaterThan(0);
  });

  it('never promises a speedup or a percentage gain', async () => {
    for (const name of ['scenario-selective-filter', 'scenario-sort', 'scenario-compound', 'scenario-join', 'extend-index']) {
      for (const recommendation of (await advise(name)).recommendations) {
        const text = [recommendation.reason, ...recommendation.benefits, ...recommendation.tradeoffs].join(' ');
        expect(text).not.toMatch(/\d+\s*(x|times) faster|faster by|guarantee|speedup of|% (faster|quicker|less time)/i);
      }
    }
  });

  it('says when it rests on estimates', async () => {
    const [recommendation] = (await advise('scenario-range', 'estimated')).recommendations;
    expect(recommendation?.basis).toBe('estimated');
    expect(recommendation?.limitations.join(' ')).toContain('estimates');
    expect(recommendation?.evidence[0]?.text).toContain('is expected to keep');
  });
});
