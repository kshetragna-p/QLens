# QLens architecture

Covers what exists today, Phases 1 to 8. Update it whenever the structure changes.

## The system

```
Browser, 127.0.0.1:5173
   |  /api/*  (Vite proxy, so the browser sees one origin)
   v
Express server, 127.0.0.1:4000
   |                                  |
   |  PostgresAdapter (pg Pool)       |  MongoDbAdapter (MongoClient)
   v                                  v
PostgreSQL 17, 127.0.0.1:5433      MongoDB 8.0, 127.0.0.1:27018
   (Docker volume)                    (Docker volumes)
```

Besides these pools, which sign in as the read-only query users, the index controls have their own small connections as the maintenance users, and QLens's own records (history, benchmarks, saved queries, monitoring samples) go through a third PostgreSQL pool as the metadata user, which can write only the `qlens_meta` tables. User queries never run on either.

QLens is a **modular monolith**: one server process, divided into modules with one-way dependencies. One developer runs it on one machine, so separate services would add network failures and deployment work and solve no problem that exists here.

## A request, layer by layer

`POST /api/databases/postgres/query` passes through these files in `server/src`:

| Step | File | Its only job |
| --- | --- | --- |
| 1 | `middleware/request-logger.ts` | Assign a request ID and log the outcome |
| 2 | `routes/database.routes.ts` | Map a URL to a controller function |
| 3 | `controllers/database.controller.ts` | Check the input with `validators/`, call a service, send the result |
| 4 | `services/query.service.ts` | Validate the query, limit how many run at once, identify and log the execution |
| 5 | `adapters/postgres/postgres-adapter.ts` | Own the connection pool and hand it to the parts below |
| 6 | `adapters/postgres/query-runner.ts` | Run the query safely. `schema-reader.ts` and `postgres-errors.ts` sit beside it |
| on error | `middleware/error-handler.ts` | Turn any error into one JSON shape |

Dependencies point downward only. A service never sees `req` or `res`, and an adapter never sees HTTP. That is why the API tests can replace both databases with a few lines of fake adapter.

Also in `server/src`: `config/env.ts` validates configuration, `validators/` holds Zod schemas for request input, `types/` holds the API contract, `utils/` holds the logger, `AppError` and shutdown. `index.ts` is the **composition root**, the one place that creates the concrete objects and connects them. `app.ts` builds Express without opening a port, which is what lets Supertest use it.

## Why the adapter interface is so small

`DatabaseAdapter` has two methods, `checkHealth()` and `close()`, because those mean the same thing for both databases. SQL and MongoDB queries, and their execution plans, do not. Forcing them into a shared `runQuery()` would hide the differences QLens exists to show. So each adapter adds its own methods:

| Adapter | Own methods |
| --- | --- |
| `PostgresAdapter` | `runQuery(sql, limits)`, `explain(sql, mode, timeoutMs)`, `measure(sql, timeoutMs)`, `listTables(countExactly)`, `readStatistics(work, timeoutMs)` |
| `MongoDbAdapter` | `runCommand(command, limits)`, `explain(command, mode, timeoutMs)`, `listCollections(countExactly)`, `withDatabase(work, timeoutMs)` |

The results differ too. PostgreSQL returns columns and rows, MongoDB returns documents, and the `engine` field tells the client which one it has.

## Running a user's query

[QUERY_ENGINE.md](QUERY_ENGINE.md) describes this completely. In short, there are two layers:

1. **Validators** in the server understand the query and explain what is wrong with it. SQL is parsed by PostgreSQL's own parser, and MongoDB commands are checked operator by operator.
2. **The databases** enforce read-only access and time limits by themselves. This layer does not trust the first one.

The rules live in one file, `config/query-rules.ts`. The validators, the API and the page all use it.

## Execution plans

[EXECUTION_PLANS.md](EXECUTION_PLANS.md) explains how to read them. The code is split by job:

| File in `server/src` | Its job |
| --- | --- |
| `adapters/postgres/read-only-session.ts` | The read-only transaction, time limit and clean-up, shared by queries and plans |
| `adapters/*/explain-runner.ts` | Ask the database for its plan and return the raw output |
| `plans/postgres-plan-parser.ts`, `plans/mongodb-plan-parser.ts` | Turn raw output into the plan model, keeping the raw output |
| `plans/postgres-diagnostics.ts`, `plans/mongodb-diagnostics.ts` | Find signals in a parsed plan |
| `plans/read-plan.ts` | Pick the parser, and fall back to a one-node plan with the raw output if parsing fails |
| `types/plan.ts` | The plan model, and the API contract |

The parsers are pure functions with no database access, so the unit tests feed them captured plans. Diagnostics are separate from parsing, so a new signal never changes how a plan is read.

**One tree, separate metrics.** Both databases share the tree fields: ID, parent, children, operation, target. Their metrics stay in engine-specific fields, because a PostgreSQL cost and a MongoDB "works" count measure different things.

**Own time is subtracted, never summed.** PostgreSQL reports each node's time including its children. The parser subtracts the children to get each node's own time, and the tests check that own times add up to the root's time in every captured plan with exact timing.

On the page, `components/plans/PlanPanel.tsx` loads on first use, because React Flow is needed only there. `utils/plan-layout.ts` places the tree with a small layout of its own, so no layout library is needed and the layout has unit tests.

## Index advisor and index controls

[INDEX_ADVISOR.md](INDEX_ADVISOR.md) describes every rule. The code is split so that the rules have no database access and can be tested on captured plans:

| File in `server/src` | Its job |
| --- | --- |
| `advisor/postgres-query-analysis.ts` | Reads conditions, joins, ORDER BY and LIMIT from PostgreSQL's parse tree |
| `advisor/mongodb-query-analysis.ts` | The same for a parsed MongoDB command |
| `advisor/postgres-advisor.ts`, `advisor/mongodb-advisor.ts` | The rules: plan evidence plus query shape, to recommendations and notes |
| `advisor/index-coverage.ts` | Whether an existing index already serves a recommendation, or would be made redundant by it |
| `advisor/index-spec.ts` | Validated identifiers, index names, and the only place commands are built |
| `services/advisor.service.ts` | Explains through QueryService, reads the catalog, applies the rules |
| `services/index-management.service.ts` | Two-step changes with confirmation tokens, and every protection check |
| `maintenance/` | The privileged connections. They run generated commands and write the change log |

**Commands are built, never accepted.** The API takes a target and columns. `index-spec.ts` checks them against strict patterns, the service checks them against the catalog, and only then is the command generated, with every identifier quoted.

**Drop protection has three independent layers:** the `qlens_` name prefix, the change log's record of creation, and the catalog, which shows primary keys, unique indexes and constraints. In PostgreSQL the catalog check runs again inside the dropping transaction. The change log must also be current: the index's key columns must equal those it was created on, and an index the log claims but that no longer exists (a dataset reload drops every index) is recorded as removed, by `npm run db:seed` and `db:reset` and whenever the server lists indexes or prepares a drop. Otherwise a stale "create" would vouch for an index of the same name created later by someone else.

## Reading the schema

**PostgreSQL** keeps its schema in catalog tables. QLens reads `pg_catalog`, because the standard `information_schema` has no indexes, sizes or row estimates. Row counts come from `pg_class.reltuples`, the planner's own estimate. An exact `count(*)` would scan every table each time the page opens.

**MongoDB** has no stored schema. QLens samples 100 documents and reports the fields, types and how often each appears. This is an inference, so a rare field can be missed, and the page states the sample size.

An exact count is made only when asked for, with `?counts=exact`. Estimated and exact counts are separate fields, so one can never be shown as the other.

## The demo dataset

[DATABASE_DESIGN.md](DATABASE_DESIGN.md) describes the tables, collections, generator and scenarios. The code is arranged like this:

| Folder | Holds |
| --- | --- |
| `database/` | Definitions only: tables, constraints, MongoDB validators, scenarios |
| `scripts/dataset/generator/` | Creates the data as plain objects. Knows no database |
| `scripts/dataset/postgres/`, `mongodb/` | Load, reset and inspect. Both provide the `DatasetManager` interface |
| `scripts/setup.mjs`, `scripts/reset-lab.mjs` | `npm run setup` (creates `.env`) and `npm run lab:reset`, which goes through the running server's API, so it uses the same checks as the page |

Unlike the server's adapters, these two do share one interface, because seeding, resetting and inspecting mean the same thing for both.

**Two sets of rights.** The scripts sign in as the administrator, because they create tables. The server signs in as a user who can only read the shop.

**Scenarios are used in three places:** the Demo Lab, the integration tests that check their plans, and the documentation. One definition means that an example cannot silently stop being true.

**Demo data and QLens's own data never mix.** They are in separate schemas (PostgreSQL) and databases (MongoDB). `db:reset` removes only the first. The command that deletes everything has another name, `db:destroy`.

## Benchmarks

[BENCHMARKING.md](BENCHMARKING.md) explains the method, the formulas and the limits.

| File in `server/src` | Its job |
| --- | --- |
| `benchmark/statistics.ts` | Summary statistics, type 7 percentiles and the Mann-Whitney U test. Pure functions |
| `benchmark/comparison.ts` | Comparability checks, the before-and-after formulas, plan and index differences, result equivalence |
| `benchmark/fingerprint.ts` | SHA-256 hashes of a result, in order and sorted |
| `services/benchmark.service.ts` | The run protocol: check, profile, warm up, measure, fingerprint. Keeps the last 20 in memory while they run, and stores each finished one in `qlens_meta.benchmark_results` |
| `adapters/postgres/explain-runner.ts` | `measurePostgresQuery`: one `EXPLAIN (ANALYZE, TIMING OFF, BUFFERS)` run, read for its timings and buffer counts |
| `utils/exclusive-activity.ts` | One lock shared by benchmarks and index changes |

**A benchmark is a background job.** `POST /api/benchmarks` returns 202 at once and the page polls. A benchmark can take up to three minutes, longer than a request should stay open, and polling lets the page show progress and offer Cancel. Cancelling takes effect between runs, because a run already sent to the database finishes or hits its own time limit.

**One lock for benchmarks and index changes.** Both databases run on one computer, so any other QLens work would distort the timings, and an index created mid-benchmark would change the plan half way through. `index.ts` creates one `ExclusiveActivity` and gives it to both services. The lock lives in the server's memory, which is enough for one process. It does not see other programs using the database.

**The rules are pure functions.** Statistics, comparisons and fingerprints take values and return values, so the unit tests check them against NumPy and SciPy without a database.

## The frontend

A single page with ten sections, chosen by the URL hash (`#workspace`, `#plans` and so on), so Back, reload and bookmarks work without a router library.

| Folder in `client/src` | Holds |
| --- | --- |
| `app/` | The shell: sections and hash routing, the logo, the status bar |
| `state/` | `WorkspaceProvider`: the chosen database, the query, and its last result, plan, advice and raw replies, kept per engine. `HealthProvider`: the last health check, and separately each database's up-or-down status, so most of the page re-renders only when a connection changes. `SettingsProvider`: preferences in `localStorage` |
| `pages/` | One component per section. Each reads the shared state and calls the API clients |
| `components/` | `ui/` (tooltip, tabs, segmented control, copy button, empty and loading states), `workspace/`, `plans/`, `advisor/`, `benchmark/`, `workbench/` (editor, results, schema tree), `history/` (save dialog), `monitoring/` (time-series chart), `lab/` (experiment runner, size results, interview script, scenario library) |
| `api/` | Typed clients, one per API area. They throw `ApiError` with the server's code and message |
| `hooks/` | Server health polling, schema, operations, history, benchmarks, Demo Lab experiments |
| `utils/` | Pure functions with unit tests: formatting, plan layout and categories, query formatting, exports, the Demo Lab experiments and their plan checks |

**Two contexts and plain React state.** Every section works on the same query, so its result, plan and advice live in one provider above the sections. No store library is needed for one user's session. A section reads `useWorkspace()` and never fetches what another section already holds.

**The workspace and the Demo Lab stay mounted** when another section opens, so the editor keeps its undo history and an interview demo keeps its timer; other sections mount when opened and unmount when left, which also stops Monitoring's polling. Monaco, React Flow and Recharts load with the first section that needs them.

**Monaco loads from the installed package**, not from the CDN that `@monaco-editor/react` uses by default, so QLens works offline. Only SQL and JSON support is included. **`Ctrl+Enter` reads the text from the editor, not from React state**: straight after a paste React may not have rendered yet, and its copy would be the old text.

**The after benchmark reuses the baseline's settings**, which the form then locks, so the two are always comparable.

**Resizable panels** come from `react-resizable-panels`, whose separators are keyboard-accessible. Their sizes are saved in `localStorage`; Settings can reset them.

**Plan step categories** (`utils/plan-category.ts`) group operations into full scan, index access, join, sort, aggregation and other. Only the first three get a colour, because more than three hues side by side cannot be told apart reliably by colour-blind readers; every card also names its kind in words.

**Nothing on the page is made up.** Every number comes from an API response: health, schema, history, plans, benchmarks, monitoring samples and the index change log. A section whose database is not connected says so instead of showing an empty chart.

**The Demo Lab keeps no state of its own.** An experiment's progress is read from the server each time: the dataset loaded now, its benchmarks found by tag (`lab:<experiment>:<size>:before` and `:after`), and whether its `qlens_` index exists. A reload, a second tab or a server restart therefore shows the same progress. The index is created and dropped through the same prepare-and-confirm controls as everywhere else; [DEMO_GUIDE.md](DEMO_GUIDE.md) describes the experiments.

## QLens's own records: history, benchmarks, saved queries, samples

Everything QLens records about its own work lives in the `qlens_meta` schema of PostgreSQL, behind one interface, `metadata/metadata-store.ts`:

| File in `server/src` | Its job |
| --- | --- |
| `metadata/postgres-metadata-store.ts` | The store used when `POSTGRES_META_USER` is set: a pool of three connections as that user, a 5 s statement timeout, and failures turned into 503 `METADATA_UNAVAILABLE` |
| `metadata/memory-metadata-store.ts` | The fallback without that user. Same behaviour, lost on restart, and the History page says so |
| `services/history.service.ts` | Records every run, explain, analysis and finished benchmark, with the numbers its response carried, never the result rows. Keeps the newest 10,000 entries |
| `services/monitoring.service.ts` | Samples the database statistics on a timer and computes rates (below) |

**A separate writer, not the query user.** The query users stay read-only, so no SQL typed into the workspace can write anything, not even to QLens's tables. The metadata user can insert, update and delete only the five `qlens_meta` tables it needs, and cannot read the demo data. `npm run db:seed` creates it from the `.env` values.

**A failed record never fails the request.** If the store is down, the query still returns its result, and the server logs a warning.

**Plans are stored, rows are not.** An explain or analysis keeps its parsed plan (without the raw database output when it is over 1 MB) in `plan_snapshots`, so the history can open it again. A run keeps only its row count. A benchmark is stored without raw plan output, and a history entry points at it; deleting the benchmark leaves the entry and clears the pointer.

## Monitoring

| File in `server/src` | Its job |
| --- | --- |
| `monitoring/postgres-monitor.ts` | One snapshot from `pg_stat_database`, `pg_stat_activity`, `pg_stat_user_tables`, `pg_statio_user_tables`, `pg_stat_user_indexes`, the size functions and, when it can be read, `pg_stat_statements` |
| `monitoring/mongodb-monitor.ts` | One snapshot from `dbStats`, `$collStats`, `$indexStats` and `serverStatus`, each of which may be refused on its own |
| `monitoring/rates.ts` | Turns stored samples into rates, and merges points for long windows |

**Sampling runs only while someone looks.** The first `GET /api/monitoring/:engine` collects a sample at once and starts a 10 s timer; five minutes without a request stops it. Requests that arrive together share one collection. While a benchmark runs, sampling pauses, so it cannot disturb the measurement, and the page says so.

**Gauges and counters are kept apart.** Sizes and connection counts describe a moment and are shown as they are. Commits, scans and block reads are cumulative counters, so the page shows them as totals "since the statistics were reset" and charts **rates**: the change between two successive samples divided by the seconds between them. No rate is computed across a statistics reset or server restart, across a gap of more than three intervals, or between samples less than half an interval apart. The buffer hit ratio is computed per interval from the change in hits and reads, not from the all-time totals.

**Bounded history.** A sample keeps only the counters and a few gauges, never the per-table detail. Samples older than 24 hours are deleted; a report returns at most 360 points, merging neighbours for long windows by total change over total time.

**QLens's own queries are left out of `pg_stat_statements`.** Every monitoring query carries the comment `/* qlens:monitoring */` inside the statement, and the session setup `/* qlens:session */`; the statement list filters both out. The application user sees only its own statements' text, and the page says so.

## Decisions worth explaining

**Connection pools.** Opening a PostgreSQL connection costs a TCP handshake, authentication and a new server process. A pool pays that once and reuses the connection. Each pool is capped at 10, because every connection uses memory on the database server. Pools open connections lazily, on first use.

**The server starts even if a database is down.** If it refused to start, the status page could not report the problem. Invalid configuration is different: no retry can fix it, so the server exits at once and names each bad variable, without printing its value.

**Two kinds of health check.** Liveness asks whether the process is running. Readiness asks whether it can do useful work. If liveness also checked the databases, a supervisor would restart a healthy server because of a database outage.

**Time limits, because a failure is not always an error.** A stopped database refuses the connection, which is an immediate error. A frozen one never replies, so without a limit the check would wait forever. Connection timeouts cover a freeze while connecting. `query_timeout` (pg) and `timeoutMS` (MongoDB) cover a freeze on a connection that is already open.

**Listeners for connection errors, idle and in use.** When PostgreSQL stops, its connections emit `error`. With no listener, Node treats that as an uncaught exception and ends the process. The pool listens only for idle connections, so the query runner listens while it uses one.

**A new MongoDB client for each first attempt.** Once connected, the driver survives outages. But if the very first connection fails, the client stays closed for good. The adapter discards it and tries again with a new one, so QLens can start before MongoDB does.

**Graceful shutdown order.** Stop accepting requests, finish the active ones, then close the pools, because an active request may still need a database. A timer forces an exit if something hangs. Windows supports `Ctrl+C` (SIGINT); ending the process from Task Manager skips shutdown, as on any platform when a process is killed.

**Least privilege.** QLens runs queries typed by a user, so the server does not connect as an administrator. PostgreSQL uses a role with `SELECT` rights only, and MongoDB uses a user with the `read` role on one database. The index controls, which must change indexes, get their own maintenance users with only that right, so the query users stay read-only. See [DATABASE_DESIGN.md](DATABASE_DESIGN.md).

**Error messages.** Database problems are mapped from their code to a plain explanation. The raw driver message goes only to the server log, because it can contain host and user names. A rejected query is the exception: its message is shown, because it describes the user's own text.

**Compose health checks that do not pass early.** Both images start a temporary server during first-time setup. The PostgreSQL check uses TCP, because the temporary server listens only on a Unix socket. The MongoDB check signs in as the app user, which setup creates last.

**Host ports 5433 and 27018.** They avoid clashing with a PostgreSQL or MongoDB already installed on the computer. Inside the containers the ports are the usual 5432 and 27017. All published ports are bound to 127.0.0.1.

**No CORS headers, and three checks for a server without sign-in.** The Vite proxy makes the page and the API one origin, so browsers will not let another website read this API's responses. Three checks in `middleware/security.ts` and `config/env.ts` close the remaining paths:

- Every `POST` must be JSON (415 otherwise), even one without a body, because browsers let any website send forms and plain text to localhost without asking, but not JSON.
- Requests addressed to a host name other than `localhost`, `127.0.0.1` or `[::1]` get 403. A website can point its own domain at 127.0.0.1 (DNS rebinding); the browser then sends that domain in the Host header.
- `SERVER_HOST` may only be a loopback address, so QLens cannot be started on a network interface by mistake.

## Dependencies

| Package | Why it is here |
| --- | --- |
| `express` 5 | HTTP routing. Version 5 forwards rejected promises to the error handler, so no wrapper is needed |
| `pg` | Native PostgreSQL driver and pool |
| `pg-cursor` | Reads part of a result. From the authors of `pg` |
| `libpg-query` 17 | PostgreSQL's own SQL parser as WebAssembly. Version 17 matches the database |
| `mongodb` | Native MongoDB driver, with a pool built into `MongoClient` |
| `monaco-editor`, `@monaco-editor/react` | The editor from VS Code, and its React wrapper |
| `recharts` 3 | Benchmark and activity charts. Colours come from CSS variables in `index.css` |
| `react-resizable-panels` 4 | Resizable, collapsible workspace panels with keyboard support |
| `lucide-react` | Icons, imported one by one so only those used are bundled |
| `sql-formatter` 15 | Formats SQL in the PostgreSQL dialect |
| `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono` | The interface and code fonts, bundled, so QLens works offline |
| `@xyflow/react` 13 | React Flow: zooming, panning, selection and the minimap for plan trees. Its theme variables are mapped onto the QLens colours in `index.css` |
| `zod` 4 | Checks untrusted input at runtime and derives the TypeScript type from the same schema |
| `react`, `react-dom` 19 | User interface |
| `vite` 8 | Development server, `/api` proxy and production build |
| `tailwindcss` 4 | Utility styles, with the theme defined in `client/src/index.css` |
| `vitest` 5, `supertest` | Test runner, and HTTP requests to the app without opening a fixed port |
| `tsx` | Runs TypeScript directly in development. Production runs compiled JavaScript |
| `concurrently` | Runs the server and client from one command on any shell |
| `eslint`, `typescript-eslint` | Static checks, including promises that nobody awaits |

Two things are built in rather than installed: Node's `process.loadEnvFile` reads `.env`, and a small logger writes one JSON object per line.

All versions are exact, and `package-lock.json` fixes the indirect ones too. `monaco-editor` 0.58.0 asks for a `dompurify` version with published security advisories, so the root `package.json` overrides it with the fixed 3.5.2. **TypeScript is held at 6.0.3**, because `typescript-eslint` 8.76 supports only versions below 6.1.

A dependency is added in the phase that first uses it.

## Keeping the API contract in step

`client/src/types` holds copies of `health.ts`, `query.ts`, `schema.ts`, `operations.ts`, `plan.ts`, `advisor.ts`, `benchmark.ts`, `history.ts` and `monitoring.ts` from `server/src/types`. Change both together. If they start to drift, move them into a shared workspace package.

## Known limits

- Other programs on the same computer can use the API, because there is no sign-in. It listens on 127.0.0.1 only and can only read the demo dataset.
- Closing the page does not cancel a running query. It ends at its time limit. A running benchmark carries on too. After a reload the page no longer shows it, but it finishes within three minutes and releases the lock.
- Without `POSTGRES_META_USER`, benchmarks, history, saved queries and monitoring samples are kept in the server's memory and lost on restart. With it, they are in `qlens_meta`, which `npm run db:seed` keeps when it reloads the dataset.
- Monitoring samples only while the page is open, so the charts have gaps for the time nobody looked. Those gaps are real.
- QLens has one theme, a dark one.
