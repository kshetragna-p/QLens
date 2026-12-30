# Learning guide

How QLens works, from the page to the database and back. Every excerpt below is from the code in this repository, shortened only where marked with `...`. Read it with the code open; the file names are given each time.

## 1. The whole system on one page

```
                         127.0.0.1 only
 ┌────────────────────┐   /api/*    ┌──────────────────────────────────────────────┐
 │ Browser            │ ──────────► │ Vite dev server :5173  (proxy)               │
 │ React page         │             └──────────────────────────────────────────────┘
 └────────────────────┘                          │
                                                 ▼
 ┌──────────────────────────────────────────────────────────────────────────────────┐
 │ Express API :4000  (one Node.js process)                                         │
 │  middleware: request id + log, host check, JSON only, body ≤ 100 kB               │
 │  routes ─► controllers (Zod) ─► services (logic) ─► adapters (drivers)            │
 └──────────────────────────────────────────────────────────────────────────────────┘
        │ qlens_app (read only)   │ qlens_maint (indexes)   │ qlens_meta (own records)
        ▼                         ▼                         ▼
 ┌───────────────────────────────────────┐      ┌──────────────────────────────────┐
 │ PostgreSQL 17 :5433                   │      │ MongoDB 8.0 :27018               │
 │  shop.*        demo data              │      │  qlens        demo data          │
 │  qlens_meta.*  history, benchmarks,   │      │  qlens_meta   index change log   │
 │                saved queries, samples │      │                                  │
 └───────────────────────────────────────┘      └──────────────────────────────────┘
            Docker Compose: two containers, two named volumes
```

The page never talks to a database. It sends JSON to the API; the API decides what may run, runs it as a user with just enough rights, and returns JSON.

## 2. What each directory does

| Directory | Responsibility |
| --- | --- |
| `client/src/app` | The shell: sections, hash routing (`#workspace`), status bar, logo |
| `client/src/state` | Shared React state: the workspace (query, results, plans, advice per engine), server health, settings |
| `client/src/pages` | One component per section |
| `client/src/components` | Pieces of those pages: editor, plan canvas, benchmark charts, lab runner, dialogs, UI kit |
| `client/src/api` | Typed `fetch` wrappers, one file per API area |
| `client/src/utils` | Pure functions with tests: formatting, plan layout, Demo Lab experiment definitions |
| `server/src/routes` | Maps a URL and method to a controller function |
| `server/src/controllers` | Reads `req`, validates it with Zod, calls a service, writes `res` |
| `server/src/validators` | Zod schemas, the SQL statement checker and the MongoDB command checker |
| `server/src/services` | The logic: queries, explain, advice, index changes, benchmarks, history, monitoring |
| `server/src/adapters` | The only code that uses the database drivers: pools, read-only sessions, cursors, error mapping |
| `server/src/plans` | Parse raw plans into one model, and find diagnostic signals |
| `server/src/advisor` | Index recommendation rules, duplicate detection, and the index command builder |
| `server/src/maintenance` | Privileged connections that run generated index commands |
| `server/src/benchmark` | Statistics, comparison, result fingerprints: pure functions |
| `server/src/metadata` | Storage for history, benchmarks, saved queries and samples |
| `server/src/monitoring` | Statistics collectors and rate calculation |
| `database/` | Table definitions, MongoDB validators, container init scripts, and the performance scenarios |
| `scripts/dataset` | The seeded generator and the `db:seed`, `db:reset`, `db:inspect` commands |
| `e2e/` | Optional Playwright browser check |
| `docs/` | Documentation |

Dependencies point one way: a page uses state and API clients; a controller uses services; a service uses adapters. A service never sees `req` or `res`, and an adapter never sees HTTP. That is why the API tests can replace a database with a five-line fake.

## 3. One request, from a click to the database

Pressing **Run** with `SELECT id FROM orders WHERE customer_id = 42` does this.

**1. The page** (`client/src/api/databases.ts`) sends JSON:

```ts
export function post<T>(path: string, body: unknown): Promise<T> {
  return send<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
```

**2. Vite** forwards `/api/*` to `127.0.0.1:4000`, so the browser sees one origin and no CORS headers are needed.

**3. Middleware** (`server/src/app.ts`) gives the request an ID, refuses host names other than localhost, refuses non-JSON POSTs, and parses at most 100 kB.

**4. The controller** (`server/src/controllers/database.controller.ts`) validates and delegates:

```ts
runQuery: async (req: Request, res: Response): Promise<void> => {
  const { engine } = parseEngineParams(req.params);
  const { query, ...limits } = parseQueryBody(req.body);
  res.json(await history.track(engine, 'run', null, query, () => queryService.run(engine, query, limits)));
},
```

`parseQueryBody` is a strict Zod schema: `query` up to 20,000 characters, `maxRows` 1 to 1,000, `timeoutMs` 100 to 30,000, and nothing else. `history.track` records the outcome after the work finishes, success or failure.

**5. The service** (`server/src/services/query.service.ts`) validates the query itself before it takes one of the 5 concurrent slots:

```ts
if (engine === 'postgres') {
  await checkSqlStatement(query);
  return this.limiters.postgres.run(() => this.adapters.postgres.runQuery(query, limits));
}
const command = parseMongoCommand(query);
return this.limiters.mongodb.run(() => this.adapters.mongodb.runCommand(command, limits));
```

A sixth simultaneous query gets HTTP 429, so slow queries cannot take the connections that health checks need.

**6. The adapter** borrows a pooled connection inside a read-only transaction (section 5) and reads at most `maxRows + 1` rows through a cursor, so it can say whether more existed without reading them.

**7. The response** carries columns, rows, row count, `truncated`, a query ID, and the measured round trip. Errors from any layer become `{ "error": { "code", "message", "requestId" } }` in `middleware/error-handler.ts`.

## 4. How the two databases run a query

**PostgreSQL** parses the SQL into a tree, rewrites it, and the **planner** considers alternative plans: a sequential scan or an index scan for each table, nested-loop, hash or merge joins, and their orders. It estimates each plan's cost from table statistics (row counts, value distributions, collected by `ANALYZE`) and runs the cheapest. The **executor** then pulls rows through the chosen tree of nodes. So PostgreSQL may rightly ignore an index: for `WHERE status = 'delivered'`, which matches 90% of orders, reading the table in order is cheaper than 9,000 random fetches.

**MongoDB** finds the indexes that could serve the filter and sort, and if there are several candidates, **races** them briefly, keeping the one that produced results first. The winner is cached per query shape. It does not estimate costs, so it uses an available index even for an unselective filter. Without an index the only plan is `COLLSCAN`: read every document.

The Demo Lab's scenario library includes "Delivered orders" to show exactly this difference.

## 5. The security boundary for user queries

QLens runs text that a user typed, so it is protected in layers, and no layer trusts the one before it.

| Layer | Where | What it stops |
| --- | --- | --- |
| Validation | `validators/sql-statement.validator.ts` | Anything but one `SELECT`, `EXPLAIN` or `SHOW`, found with PostgreSQL's own parser |
| Read-only role | `database/postgres/init/01-create-app-role.sql` | `qlens_app` has `SELECT` on `shop` only |
| Read-only transaction | `adapters/postgres/read-only-session.ts` | Any write, even through a function |
| One statement | the extended query protocol | `SELECT 1; DROP ...` |
| Time limit | `statement_timeout`, plus a watchdog | Runaway queries |
| Session reset | `ROLLBACK` then `DISCARD ALL` | Settings or advisory locks leaking to the next user |

The parser walks the whole tree, because a write can hide inside a `WITH` or under `EXPLAIN`:

```ts
/** Walks the whole syntax tree, because a write can hide in a CTE or under EXPLAIN. */
function rejectNestedWrites(node: unknown): void {
  ...
    if (key.endsWith('Stmt') && key !== 'SelectStmt') throw new UnsupportedQueryError(...);
    if (key === 'intoClause') throw new UnsupportedQueryError('SELECT INTO creates a table, so it is not supported.');
    if (key === 'lockingClause') throw new UnsupportedQueryError('FOR UPDATE and FOR SHARE lock rows for writing, ...');
  ...
}
```

Searching for the word `DELETE` would reject `SELECT 'DELETE'` and miss a `DELETE` inside a CTE; a real parser does neither.

The session wrapper:

```ts
await client.query('BEGIN TRANSACTION READ ONLY');
await client.query(`SELECT /* qlens:session */ set_config('statement_timeout', $1, true)`, [`${timeoutMs}ms`]);
return await work(client);
...
// finally: ROLLBACK and DISCARD ALL, or destroy the connection if either fails
```

For MongoDB there is no parser to borrow, so `validators/mongo-operators.validator.ts` checks every key at every depth against allow-lists in `config/query-rules.ts`: three commands, 22 filter operators, 24 pipeline stages. `$where`, `$function`, `$accumulator`, `$out` and `$merge` are refused wherever they appear, and `system.*` collections cannot be named. The MongoDB user has only the `read` role, and every command carries `maxTimeMS`.

`server/tests/integration/security.integration.test.ts` sends 127 attacks through the real API and then checks, with a snapshot, that data, metadata, indexes, functions, roles and settings are unchanged.

## 6. Execution plans: collected, parsed, diagnosed

**Collected** (`adapters/*/explain-runner.ts`). PostgreSQL: `EXPLAIN (FORMAT JSON, SETTINGS)` for an estimated plan, adding `ANALYZE, BUFFERS` for a measured one. MongoDB: `explain` with `queryPlanner` or `executionStats`. Both run inside the same read-only session and time limit as queries. Before wrapping, the query is checked again *with* the prefix, so wrapping cannot change what runs.

**Parsed** (`plans/postgres-plan-parser.ts`, `plans/mongodb-plan-parser.ts`) into one model: a list of nodes with ID, parent, children, operation and target, plus engine-specific metrics. Two details matter for correctness:

- PostgreSQL reports per-loop values, so rows and time are multiplied by `loops`; below a `Gather`, loops are parallel workers instead.
- PostgreSQL reports each node's time **including its children**. A node's own time is computed by subtraction:

```ts
/** A node's own time: its inclusive time minus that of its children. */
const childTime = counted.reduce((sum, child) => sum + (child.actual?.inclusiveTimeMs ?? 0), 0);
const self = actual.inclusiveTimeMs - childTime;
actual.selfTimeMs = Math.max(self, 0);
```

A unit test checks, for every captured plan, that own times add up to the root's time.

**Diagnosed** (`plans/*-diagnostics.ts`): 18 signals such as "a sequential scan kept 0.3% of the rows it read", "estimated 1 row, got 3,000", "sort spilled to disk", or "examined 10,000 documents to return 30". They are labelled as clues, not verdicts.

**Drawn** by `client/src/components/plans/` with React Flow, laid out by a small tested function in `utils/plan-layout.ts`.

## 7. Index recommendations

`services/advisor.service.ts` gathers four kinds of evidence: a measured plan, the query's parse tree (`advisor/postgres-query-analysis.ts` extracts equality and range conditions, join columns, `ORDER BY` and `LIMIT`), the existing indexes, and table sizes. Fixed rules in `advisor/postgres-advisor.ts` and `advisor/mongodb-advisor.ts` turn evidence into recommendations. The thresholds are constants:

```ts
export const POSTGRES_LIMITS = {
  /** Below this, reading the whole table is cheap, and an index adds upkeep for little gain. */
  minTableRows: 1_000,
  /** A scan that keeps at most this share of what it reads is selective. */
  selectiveShare: 0.1,
  /** And it must avoid at least this many rows, or the gain is too small to matter. */
  minRowsAvoided: 1_000,
  ...
};
```

**Worked example.** For `WHERE customer_id = 42` on 10,000 orders, the measured plan shows a `Seq Scan on orders` that read 10,000 rows and kept 30 (0.3%, under 10%, and 9,970 avoided). The parse tree says the condition is an equality on `customer_id`. No index starts with that column. So the rule `PG_EQUALITY_FILTER` recommends `orders (customer_id)`, citing the plan node as evidence.

Key order follows B-tree logic: equality columns first, then either the `ORDER BY` columns or one range column, never both. `advisor/index-coverage.ts` skips a recommendation that an existing index already serves, knowing that equality keys can be in any order and a sort can be read backwards. When no index would help, a note says why ("the filter keeps 90% of the table", "the table has 40 rows").

**Creating the index** never accepts SQL from the client. `advisor/index-spec.ts` validates names against strict patterns and builds the command with every identifier quoted:

```ts
export const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`;
...
return `CREATE INDEX ${quoteIdentifier(name)} ON ${quoteIdentifier(DEMO_SCHEMA)}.${quoteIdentifier(spec.target)} USING btree (${keys.join(', ')})`;
```

`services/index-management.service.ts` returns that command with a single-use confirmation token that expires after two minutes. Only `apply` with the token runs it, as `qlens_maint`, which can manage indexes but cannot read QLens's data. Every change is logged in `qlens_meta.index_changes`. Only indexes whose name starts with `qlens_`, that the log shows QLens created, and that the catalog shows are not behind a constraint, can be dropped.

## 8. Benchmark statistics

`services/benchmark.service.ts` runs a benchmark in the background (the API answers 202 and the page polls): check the dataset, profile once, warm up, measure one run at a time, fingerprint the result. `benchmark/statistics.ts` holds the maths as pure functions.

**Percentile** (Hyndman and Fan type 7, as NumPy, R and Excel do):

```ts
export function quantile(sorted: readonly number[], p: number): number {
  const h = (sorted.length - 1) * p;
  const lower = Math.floor(h);
  const below = sorted[lower] as number;
  const above = sorted[Math.min(lower + 1, sorted.length - 1)] as number;
  return below + (h - lower) * (above - below);
}
```

With 20 runs, `h = 19 × 0.95 = 18.05`, so p95 is the 19th value plus 5% of the gap to the 20th.

**Is the difference real?** A two-sided **Mann-Whitney U test** ranks all runs from both benchmarks together. If the after-runs are systematically faster, their ranks cluster at the bottom. `U` is computed from the rank sums and turned into a p-value with the normal approximation, tie correction and continuity correction, the same as SciPy's `mannwhitneyu(method="asymptotic")`. The unit tests compare four cases against SciPy. It is used instead of a t-test because run times are skewed (they have a floor and a long tail), and it makes no assumption of a normal distribution.

**Example from a real run** (Demo Lab experiment 1, small dataset): median 0.44 ms before, 0.030 ms after, so the difference is −0.41 ms, change −93%, speedup about 15×, p < 0.001, and the SHA-256 fingerprints matched: same rows.

## 9. Query history

`services/history.service.ts` wraps every run, explain and analysis:

```ts
/**
 * Records every run, explain, analysis and benchmark made through the API, with the numbers
 * the response carried and, for plans, the plan itself. Never the rows a query returned.
 * A failure to record is logged and does not fail the request: the user's query matters more.
 */
export class HistoryService { ... }
```

Each entry stores engine, action, query text, time, status, duration **and what measured it** (QLens's round trip or the database's own time, never mixed), row count, the plan's metrics, and the error if any. An explain stores its parsed plan in `qlens_meta.plan_snapshots`, so History can reopen it. A finished benchmark becomes one entry pointing to `qlens_meta.benchmark_results`.

`metadata/postgres-metadata-store.ts` writes with a separate user, `qlens_meta`, that can change only those tables. The query user cannot read them at all. Search uses `ILIKE` with `%` and `_` escaped, so they match themselves. The newest 10,000 entries are kept. Without the metadata user configured, `metadata/memory-metadata-store.ts` keeps the same data in memory, and the page says so.

## 10. Monitoring

`monitoring/postgres-monitor.ts` reads `pg_stat_database`, `pg_stat_activity`, `pg_stat_user_tables`, `pg_statio_user_tables`, `pg_stat_user_indexes` and `pg_stat_statements`. Two kinds of number come back:

- **Gauges** describe a moment: connections, sizes. Shown as they are.
- **Counters** only grow: commits, scans, block reads since the statistics were reset. A total alone says little, so `monitoring/rates.ts` charts **rates**: the change between successive samples divided by the seconds between them. No rate is computed across a reset (a counter going down, or the reset time changing), across a gap of more than three intervals, or between samples less than half an interval apart.

The buffer hit ratio is computed per interval from the change in hits and reads, not from all-time totals, so a recent burst of disk reads is visible. Samples are taken every 10 s only while the page is open, kept 24 hours, and paused during benchmarks.

## 11. Docker Compose

`docker-compose.yml` defines two services, each with a named volume, a health check, and a port published on 127.0.0.1 only:

```yaml
postgres:
  image: postgres:17.12-bookworm
  command: ["postgres", "-c", "shared_preload_libraries=pg_stat_statements", ...]
  environment:
    POSTGRES_PASSWORD: ${POSTGRES_ADMIN_PASSWORD:?Copy .env.example to .env first}
  ports:
    - "127.0.0.1:${POSTGRES_PORT:-5433}:5432"
  volumes:
    - postgres_data:/var/lib/postgresql/data
    - ./database/postgres/init:/docker-entrypoint-initdb.d:ro
```

Values come from `.env`; a missing one stops Compose with a message. The init scripts create the read-only users the first time a volume is empty. `npm run db:up` runs `docker compose up -d --wait`, which returns once both health checks pass. The Node app is not containerized: it runs on the host and connects to the published ports, which keeps the edit-and-reload loop fast and `npm start` simple.

## 12. Why these technologies

| Choice | Reason |
| --- | --- |
| PostgreSQL and MongoDB | A relational and a document database with mature `EXPLAIN` output, so the same questions show different engines |
| Native drivers, no ORM | QLens is about what the database receives. An ORM would generate the SQL and hide it |
| `libpg-query` | PostgreSQL's own parser, so validation and analysis agree exactly with the database |
| Express 5 | Small, well known; version 5 forwards rejected promises to the error handler |
| Zod | One schema gives runtime validation and the TypeScript type |
| React, Vite, TypeScript | Fast development loop and shared types with the API |
| Monaco, React Flow, Recharts | The VS Code editor, an interactive graph for plan trees, and charts that read colours from CSS variables |
| Vitest and Supertest | One test runner for both sides; HTTP tests without opening a port |
| Docker Compose | Pinned database versions, one command to start, the same on Windows and Linux |
| Modular monolith | One developer, one machine: separate services would add network failures and solve nothing here |

## 13. Security boundaries in one table

| Boundary | Mechanism |
| --- | --- |
| Network | Server and containers bind to 127.0.0.1; `SERVER_HOST` must be loopback |
| Browser | Requests for other host names get 403 (DNS rebinding); POSTs must be JSON (cross-site forms) |
| Input | Strict Zod schemas; body limit 100 kB; query length 20,000 |
| User queries | Parser validation, read-only role, read-only transaction, time limit, session reset |
| Index changes | Structured request, generated command, single-use token, separate user, name prefix, change log |
| QLens's records | Separate writer user; unreachable for the query user |
| Secrets | `.env` ignored by Git; logger removes secret fields; errors never echo driver messages or credentials |
| Tests | PostgreSQL integration tests use their own database; the browser check refuses the working database |

## 14. Where to start reading the code

1. `server/src/index.ts`, the composition root: every object created and connected in one place.
2. `server/src/services/query.service.ts`, then `adapters/postgres/read-only-session.ts`.
3. `server/src/validators/sql-statement.validator.ts`.
4. `server/src/plans/postgres-plan-parser.ts` with a fixture from `server/tests/fixtures`.
5. `server/src/advisor/postgres-advisor.ts` and its tests.
6. `server/src/benchmark/statistics.ts` and `server/tests/unit/benchmark-statistics.test.ts`.
7. `client/src/state/workspace.tsx`, then `client/src/pages/WorkspacePage.tsx`.
