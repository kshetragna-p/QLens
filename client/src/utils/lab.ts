import type { IndexColumnSpec } from '../types/advisor';
import type { Benchmark, Comparison, DatasetSize, Measurement } from '../types/benchmark';
import type { DatabaseEngine } from '../types/engine';
import type { ExecutionPlan } from '../types/plan';

/** A plan step to look for: an operation, optionally on one table or collection. */
export interface StepMatch {
  operation: string;
  relation?: string;
}

export interface LabExperiment {
  id: string;
  engine: DatabaseEngine;
  title: string;
  /** The DBMS idea it demonstrates, in a few words. */
  concept: string;
  problem: string;
  /** The tables or collections involved, as a short schema listing. */
  schema: string;
  query: string;
  /** Why this query should be slow, before anything is measured. */
  expectedIssue: string;
  /** What the baseline plan is expected to contain. */
  before: StepMatch[];
  optimization: {
    target: string;
    columns: IndexColumnSpec[];
    rationale: string;
  };
  /** Once the index exists: steps expected to disappear. Using the index is always expected. */
  gone: StepMatch[];
  measurement: Measurement;
  /** Why the expected improvement might not appear. Shown when it does not. */
  reasons: string[];
  /** The concept, explained in a few paragraphs. */
  explanation: string[];
  /** Experiment 6 measures the same thing at every dataset size. */
  acrossSizes?: boolean;
}

const POSTGRES_ORDERS = `shop.orders
  id            integer  primary key
  customer_id   integer  references customers (no index)
  status        text
  total_cents   integer  (no index)
  ordered_at    timestamptz`;

const COMMON_POSTGRES_REASONS = [
  'At the small dataset the table fits in a few hundred 8 kB pages, all in memory, so a full scan is already fast and the difference may be within the noise.',
  'The planner chooses by estimated cost. If statistics are stale or the filter matches many rows, it can rightly prefer the scan; run ANALYZE (npm run db:seed does) and check the estimated rows.',
  'Timing varies with what else the machine is doing. The comparison only calls a difference faster or slower when the Mann-Whitney test says it is unlikely to be chance.',
];

const COMMON_MONGO_REASONS = [
  'At the small dataset the collection fits in memory, so a collection scan is already fast and the difference may be within the noise.',
  'MongoDB caches the winning plan for a query shape. A cached plan is replaced when the collection changes enough or the index set changes; creating the index clears it.',
  'Application time includes the round trip and transferring the result, which an index does not shorten.',
];

export const EXPERIMENTS: LabExperiment[] = [
  {
    id: 'pg-index-scan',
    engine: 'postgres',
    title: 'Sequential scan versus index scan',
    concept: 'B-tree index lookup',
    problem: 'Customer support opens one customer\u2019s orders many times a day. The query reads the whole orders table to find a handful of rows.',
    schema: POSTGRES_ORDERS,
    query: `SELECT id, status, total_cents, ordered_at
FROM orders
WHERE customer_id = 42;`,
    expectedIssue:
      'Nothing indexes customer_id, so PostgreSQL can only read every page of orders and test each row: a Seq Scan whose cost grows with the table, although only a few rows match.',
    before: [{ operation: 'Seq Scan', relation: 'orders' }],
    optimization: {
      target: 'orders',
      columns: [{ name: 'customer_id', order: 'asc' }],
      rationale:
        'An equality filter on one column is the textbook case for a B-tree: the lookup descends the tree in a few page reads and visits only the matching rows.',
    },
    gone: [{ operation: 'Seq Scan', relation: 'orders' }],
    measurement: 'database',
    reasons: COMMON_POSTGRES_REASONS,
    explanation: [
      'A sequential scan reads every page of the table and checks the condition on every row. Its cost is proportional to the size of the table, whatever the number of matches.',
      'A B-tree index keeps the column\u2019s values sorted, with pointers to the rows. Finding one value takes a descent of a few levels, logarithmic in the number of rows, followed by reading only the matching rows. PostgreSQL may use a plain Index Scan, or a Bitmap Index Scan that collects row locations first and then reads each table page once.',
      'The planner compares estimated costs. An index wins for selective filters; for a filter that matches most rows, reading the table sequentially is cheaper, and PostgreSQL will rightly ignore the index.',
    ],
  },
  {
    id: 'pg-join',
    engine: 'postgres',
    title: 'Join optimization with an index on the join key',
    concept: 'Nested loop with an index lookup',
    problem: 'A product page lists who bought the product. The join reads every order item to find the few that belong to one product.',
    schema: `shop.products     id integer primary key, name, price_cents
shop.order_items  (order_id, product_id) primary key
                  product_id references products (no index of its own)
shop.orders       id integer primary key, ordered_at`,
    query: `SELECT o.id, o.ordered_at, i.quantity
FROM products p
JOIN order_items i ON i.product_id = p.id
JOIN orders o ON o.id = i.order_id
WHERE p.id = 321;`,
    expectedIssue:
      'The primary key of order_items starts with order_id, so it cannot find items by product_id. PostgreSQL scans all of order_items for the one product, then joins the result to orders.',
    before: [{ operation: 'Seq Scan', relation: 'order_items' }],
    optimization: {
      target: 'order_items',
      columns: [{ name: 'product_id', order: 'asc' }],
      rationale:
        'A foreign key used in joins usually deserves its own index. With it, the items of one product are a direct lookup, and each one finds its order through the orders primary key.',
    },
    gone: [{ operation: 'Seq Scan', relation: 'order_items' }],
    measurement: 'database',
    reasons: COMMON_POSTGRES_REASONS,
    explanation: [
      'PostgreSQL joins with a nested loop, a hash join or a merge join. For a few rows on one side, a nested loop with an index lookup on the other side is cheapest: for each outer row, a few page reads find the matching inner rows.',
      'A composite primary key (order_id, product_id) can only be searched from its first column, like a phone book sorted by surname cannot find people by first name. A lookup by product_id needs an index that starts with product_id.',
      'PostgreSQL does not create indexes for foreign keys automatically. Whether one is worth its write cost depends on how often the join or a delete on the parent table needs it.',
    ],
  },
  {
    id: 'pg-sort',
    engine: 'postgres',
    title: 'Sorting with and without a suitable index',
    concept: 'Reading an index in order instead of sorting',
    problem: 'A dashboard shows the 20 largest orders. To find them, every order is read and compared.',
    schema: POSTGRES_ORDERS,
    query: `SELECT id, customer_id, total_cents
FROM orders
ORDER BY total_cents DESC
LIMIT 20;`,
    expectedIssue:
      'With no index on total_cents, PostgreSQL reads the whole table and keeps the top 20 in a Sort node (a top-N heapsort). The work grows with the table, although only 20 rows are returned.',
    before: [{ operation: 'Seq Scan', relation: 'orders' }, { operation: 'Sort' }],
    optimization: {
      target: 'orders',
      columns: [{ name: 'total_cents', order: 'asc' }],
      rationale:
        'A B-tree on total_cents stores the values in order. PostgreSQL can read it from the end (Index Scan Backward) and stop after 20 rows, with no sort at all.',
    },
    gone: [{ operation: 'Sort' }],
    measurement: 'database',
    reasons: COMMON_POSTGRES_REASONS,
    explanation: [
      'Sorting needs every input row before it can return the first one. With LIMIT, PostgreSQL uses a top-N heapsort that keeps only N rows in memory, but it still reads the whole table.',
      'An index already holds the rows in key order. Reading it in order returns rows already sorted, so the LIMIT can stop the scan early. A B-tree can be read in both directions, so an ascending index serves ORDER BY ... DESC as well.',
      'This is why the plan for ORDER BY ... LIMIT often changes more than the plan for a filter: the index removes both the full read and the sort.',
    ],
  },
  {
    id: 'mongo-index-scan',
    engine: 'mongodb',
    title: 'Collection scan versus index scan',
    concept: 'COLLSCAN and IXSCAN',
    problem: 'The same support screen, on MongoDB: one customer\u2019s orders are found by examining every document in the collection.',
    schema: `orders {
  _id, customerId: int (no index), status: string,
  totalCents: int, orderedAt: date,
  items: [ { productId, quantity, unitPriceCents } ],
  payments: [ ... ]
}`,
    query: JSON.stringify({ find: 'orders', filter: { customerId: 42 }, projection: { items: 0, payments: 0 } }, null, 2),
    expectedIssue:
      'Without an index on customerId, the only plan is a COLLSCAN: totalDocsExamined equals the size of the collection, while nReturned is a handful.',
    before: [{ operation: 'COLLSCAN' }],
    optimization: {
      target: 'orders',
      columns: [{ name: 'customerId', order: 'asc' }],
      rationale:
        'A single-field index on customerId turns the query into an IXSCAN followed by FETCH: keys examined and documents examined both drop to the number of matches.',
    },
    gone: [{ operation: 'COLLSCAN' }],
    measurement: 'application',
    reasons: COMMON_MONGO_REASONS,
    explanation: [
      'A COLLSCAN reads every document. An IXSCAN walks the B-tree index for the matching keys, and FETCH loads only the documents they point to.',
      'The numbers to compare are totalKeysExamined, totalDocsExamined and nReturned. In an ideal plan all three are close to each other.',
      'Unlike PostgreSQL, MongoDB does not estimate costs: it races candidate plans briefly and caches the winner. It will usually use an available index even for unselective filters.',
      'Benchmarks here use application time, because MongoDB reports database time in whole milliseconds, which is too coarse for small datasets.',
    ],
  },
  {
    id: 'mongo-compound',
    engine: 'mongodb',
    title: 'Compound index: equality, then sort',
    concept: 'The equality, sort, range rule',
    problem: 'The account page shows a customer\u2019s 10 latest orders. MongoDB examines every document and sorts the matches in memory.',
    schema: `orders {
  _id, customerId: int, status: string,
  totalCents: int, orderedAt: date (neither indexed), ...
}`,
    query: JSON.stringify(
      { find: 'orders', filter: { customerId: 1 }, projection: { status: 1, totalCents: 1, orderedAt: 1 }, sort: { orderedAt: -1 }, limit: 10 },
      null,
      2,
    ),
    expectedIssue:
      'The plan is a COLLSCAN followed by an in-memory SORT stage. A single-field index on customerId would remove the scan but still leave the sort.',
    before: [{ operation: 'COLLSCAN' }, { operation: 'SORT' }],
    optimization: {
      target: 'orders',
      columns: [
        { name: 'customerId', order: 'asc' },
        { name: 'orderedAt', order: 'asc' },
      ],
      rationale:
        'Equality field first, sort field second. Within one customerId the index entries are already ordered by orderedAt, so MongoDB reads them backwards, stops after 10, and needs no SORT stage.',
    },
    gone: [{ operation: 'COLLSCAN' }, { operation: 'SORT' }],
    measurement: 'application',
    reasons: COMMON_MONGO_REASONS,
    explanation: [
      'A compound index is sorted by its first field, then by the second within equal first values, and so on. That makes the order of fields matter.',
      'The equality, sort, range (ESR) guideline puts fields tested for equality first, then the sort field, then range filters. Here the equality on customerId narrows to one customer, and the entries for that customer are already in orderedAt order.',
      'With the fields the other way round, (orderedAt, customerId), the index could still provide the order but would have to skip through every customer\u2019s entries. The same rule applies to PostgreSQL composite B-tree indexes.',
    ],
  },
  {
    id: 'pg-sizes',
    engine: 'postgres',
    title: 'The same query at different dataset sizes',
    concept: 'Linear versus logarithmic growth',
    problem:
      'A query that is fast on a small table can become slow as the table grows. This experiment measures one lookup, without and with an index, at each dataset size.',
    schema: POSTGRES_ORDERS,
    query: `SELECT id, status, total_cents, ordered_at
FROM orders
WHERE customer_id = 42;`,
    expectedIssue:
      'A sequential scan reads every row, so its time should grow roughly in proportion to the number of orders. An index lookup should stay nearly flat, growing with the logarithm of the table size and the number of matches.',
    before: [{ operation: 'Seq Scan', relation: 'orders' }],
    optimization: {
      target: 'orders',
      columns: [{ name: 'customer_id', order: 'asc' }],
      rationale: 'The same index as experiment 1, so the only thing that changes between measurements is the size of the table.',
    },
    gone: [{ operation: 'Seq Scan', relation: 'orders' }],
    measurement: 'database',
    acrossSizes: true,
    reasons: [...COMMON_POSTGRES_REASONS, 'Customer 42 has more orders in a larger dataset, so the index lookup also returns more rows as the data grows.'],
    explanation: [
      'Doubling a table doubles the work of a full scan: it is O(n). A B-tree has few levels even for millions of rows, so a lookup costs O(log n) plus the rows it returns.',
      'Load another size with npm run db:seed medium (or large), then come back here: results already measured are kept, because QLens stores them outside the demo dataset.',
      'At small sizes the difference may be under a millisecond and dominated by fixed overheads. The gap is what grows.',
    ],
  },
];

export const experimentById = (id: string) => EXPERIMENTS.find((experiment) => experiment.id === id);

/** The benchmark settings every experiment uses, so before and after are measured the same way. */
export const LAB_RUNS = { warmupRuns: 3, measuredRuns: 20, timeoutMs: 10_000 } as const;

/** Tags group an experiment's benchmarks: lab:<id>:<size>:before and ...:after. */
export const labTag = (experimentId: string, size: DatasetSize, slot?: 'before' | 'after') => `lab:${experimentId}:${size}:${slot ?? ''}`;

/** The name QLens gives the index. Mirrors indexNameFor on the server, for the short names used here. */
export function labIndexName(engine: DatabaseEngine, target: string, columns: IndexColumnSpec[]): string {
  if (engine === 'mongodb') return `qlens_${columns.map(({ name, order }) => `${name}_${order === 'desc' ? -1 : 1}`).join('_')}`;
  return `qlens_${target}_${columns.map(({ name, order }) => (order === 'desc' ? `${name}_desc` : name)).join('_')}_idx`;
}

/** Each step of a plan as one line, such as "Seq Scan on orders". */
export function planSteps(plan: ExecutionPlan | null): string[] {
  return plan?.nodes.map(({ operation, target }) => (target ? `${operation} ${target}` : operation)) ?? [];
}

// "Parallel Seq Scan" is a sequential scan too: PostgreSQL parallelizes it on larger tables.
const matches = (plan: ExecutionPlan, { operation, relation }: StepMatch) =>
  plan.nodes.some(
    (node) => (node.operation === operation || node.operation === `Parallel ${operation}`) && (relation === undefined || node.relation === relation),
  );

export const describeStep = ({ operation, relation }: StepMatch) => (relation ? `${operation} on ${relation}` : operation);

export interface PlanCheck {
  /** Whether any step uses the experiment's index. */
  usesIndex: boolean;
  /** Steps that were expected to disappear but are still there. */
  remaining: StepMatch[];
  /** Expected baseline steps that are missing. */
  missing: StepMatch[];
}

export function checkPlan(plan: ExecutionPlan | null, indexName: string, expectPresent: StepMatch[], expectGone: StepMatch[]): PlanCheck | null {
  if (!plan) return null;
  return {
    usesIndex: plan.nodes.some((node) => node.index === indexName || (node.target?.includes(indexName) ?? false)),
    remaining: expectGone.filter((step) => matches(plan, step)),
    missing: expectPresent.filter((step) => !matches(plan, step)),
  };
}

export type Outcome = 'as-expected' | 'plan-changed-not-faster' | 'partial-plan-change' | 'plan-unchanged';

/** What actually happened, from the optimized plan and the comparison. Never assumed. */
export function classify(after: PlanCheck | null, comparison: Comparison | null): Outcome | null {
  if (!after || !comparison) return null;
  if (!after.usesIndex) return 'plan-unchanged';
  if (after.remaining.length > 0) return 'partial-plan-change';
  return comparison.verdict === 'faster' ? 'as-expected' : 'plan-changed-not-faster';
}

/** The newest finished-or-running benchmark of a slot, from a list that is newest first. */
export function latest(benchmarks: Benchmark[], tag: string): Benchmark | null {
  return benchmarks.find((benchmark) => benchmark.config.tag === tag && benchmark.status !== 'cancelled') ?? null;
}

/** An after benchmark counts only if it started after the baseline it is compared with. */
export function isAfter(before: Benchmark | null, after: Benchmark | null): boolean {
  return Boolean(before && after && Date.parse(after.environment.startedAt) > Date.parse(before.environment.startedAt));
}
