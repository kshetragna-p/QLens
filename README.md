# QLens

**Database Performance & Query Optimization Platform**

QLens is a local database engineering tool for executing queries, inspecting execution plans, identifying indexing opportunities, and measuring query performance across PostgreSQL and MongoDB.

*Understand queries. Identify bottlenecks. Optimize performance.*

QLens runs on one computer: a React page, an Express API, and both databases in Docker. Execution metrics are collected from real database operations; benchmark summaries are calculated from measured runs.

**358 integration tests passed · PostgreSQL 17 / MongoDB 8 · Local-first architecture**

[Getting started](#installation-windows-powershell) · [Architecture](#architecture) · [Benchmark results](#benchmark-results) · [Testing](#testing) · [Documentation](#documentation)

## Problem statement

Optimizing a slow query requires more than comparing two execution times. QLens addresses three practical questions:

- What did the database actually do, and which step was expensive?
- Which index would avoid that work, and what would it cost?
- Did the change really make the query faster, or was the second run just warmer?

QLens answers each one from evidence: the database's own execution plan, fixed rules that read the plan and the query's parse tree, and repeated measurements compared with a statistical test. It works the same way for a relational database and a document database, so their differences can be seen side by side.

## Features

- **Read-only query workspace.** A Monaco editor runs one SQL `SELECT`, `WITH`, `EXPLAIN` or `SHOW`, or one MongoDB `find`, `countDocuments` or `aggregate`. Results are bounded by row count, size and time.
- **Execution plans.** Plans from `EXPLAIN (ANALYZE, BUFFERS)` and from MongoDB `explain` with `executionStats` are drawn as interactive trees, with available node timings, row counts, buffer statistics and 18 diagnostic signals.
- **Index advisor.** 7 PostgreSQL and 4 MongoDB rules turn plan evidence into recommendations, each with its reason, trade-offs and the exact command. 16 kinds of note explain why no index would help.
- **Safe index controls.** Create a recommended index, or drop one QLens created, in two steps: the server shows the generated command, then runs it after confirmation, through a separate maintenance connection with validated operations restricted by the application to supported `qlens_` indexes.
- **Benchmarks.** Warm-up runs, then up to 100 measured runs, in database time or round-trip time. Median, p95, standard deviation, a Mann-Whitney U test, plan differences, and a SHA-256 check that both versions returned the same rows. CSV and JSON export.
- **Monitoring.** Connections, sizes, scans, cache hit ratio, transactions and `pg_stat_statements` for PostgreSQL; collection sizes, index usage and operation counters for MongoDB. Cumulative counters and instantaneous values are labelled apart, and rates are computed from successive samples.
- **Query history and saved queries**, stored in PostgreSQL. Result rows are never stored.
- **Demo Lab.** Six reproducible experiments (sequential versus index scan, join, sort, MongoDB collection scan, MongoDB compound index, growth with dataset size) and a five-minute interview mode.
- **Deterministic datasets.** One seeded generator fills both databases with the same online shop: 10,000, 100,000 or 500,000 orders.

## Technology stack

| Layer | Choice |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS 4, Monaco Editor, React Flow, Recharts |
| Backend | Node.js 22, Express 5, TypeScript, Zod 4 |
| Databases | PostgreSQL 17 through `pg` and `pg-cursor`; MongoDB 8.0 through the official driver. No ORM |
| SQL parsing | `libpg-query`: PostgreSQL's own parser, compiled to WebAssembly |
| Tests | Vitest, Supertest, and an optional Playwright browser check |
| Runtime | Docker Compose for the databases; the app runs with Node on the host |

## Architecture

```
 Browser  http://127.0.0.1:5173
    |  React page. /api/* goes through the Vite proxy, so page and API share one origin
    v
 Express API  127.0.0.1:4000                       modular monolith
    routes -> controllers -> services -> adapters
    |              |                 |                   |
    | query user   | maintenance     | metadata user     | query user
    | (read only)  | user (indexes)  | (qlens_meta only) | (read only)
    v              v                 v                   v
 PostgreSQL 17  127.0.0.1:5433                    MongoDB 8.0  127.0.0.1:27018
   schema shop        demo data                     database qlens       demo data
   schema qlens_meta  history, benchmarks, ...      database qlens_meta  index change log
            (Docker containers, data in named volumes)
```

One server process, divided into modules with one-way dependencies: a route maps a URL, a controller validates input with Zod, a service holds the logic, and an adapter is the only code that talks to a database. Separate query, maintenance and metadata roles reduce the risk of unintended modifications to demo data. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains each decision, and [docs/LEARNING_GUIDE.md](docs/LEARNING_GUIDE.md) follows a request from the page to the database and back.

## Database design

Both databases hold the same facts about an online shop, generated from the same seed.

| PostgreSQL (schema `shop`) | MongoDB (database `qlens`) |
| --- | --- |
| `categories`, `customers`, `products`, `orders`, `order_items`, `payments`, with primary keys, foreign keys and checks | `customers`, `products`, and `orders` with items and payments **embedded**, enforced by `$jsonSchema` validators |

Only the indexes behind primary keys and unique constraints exist. Indexes that the queries need, such as one on `orders.customer_id`, are **missing on purpose**, so that there is something to find. QLens's own data lives apart from the demo data, in `qlens_meta`, which seeding and resetting never touch. [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) has the ER diagram and the reasoning behind embedding versus referencing.

## Installation (Windows PowerShell)

You need **Node.js 22.13 or newer** and **Docker Desktop**, running. Clone the repository and open its folder in VS Code. Use the PowerShell terminal for the following commands.

```powershell
git clone https://github.com/kshetragna-p/QLens.git
cd QLens
```

```powershell
npm ci           # installs the exact versions in package-lock.json
npm run setup    # creates .env, starts both databases, loads the small dataset
npm start        # starts the API and the page
```

Open <http://127.0.0.1:5173>.

`npm run setup` runs three steps you can also run alone: it copies `.env.example` to `.env` if there is none, then runs `npm run db:up` and `npm run db:seed`. The passwords in `.env.example` are for local use only; `.env` is ignored by Git.

If PowerShell refuses to run `npm` scripts, use `npm.cmd` in place of `npm`, or run `Set-ExecutionPolicy -Scope Process RemoteSigned` in that window.

## Common commands

| Task | Command |
| --- | --- |
| Start QLens | `npm start`, then open <http://127.0.0.1:5173>. Stop it with `Ctrl+C` |
| Stop the databases | `npm stop` (data is kept) |
| Restart the databases | `npm run db:restart` |
| Start the databases again | `npm run db:up` |
| Load a dataset | `npm run db:seed`, `npm run db:seed medium` or `npm run db:seed large` |
| Reset experiments | `npm run lab:reset`, with QLens running: drops every index QLens created and deletes the Demo Lab's stored benchmarks. History and saved queries are kept |
| Check both connections | `npm run check:health` |
| Inspect the dataset | `npm run db:inspect` |
| Remove everything, data included | `npm run db:destroy` |

## Application workflow

The page opens in the **Query Workspace**. `Alt+1` to `Alt+9` and `Alt+0` open the ten sections, and `?` lists every shortcut. The selector in the header switches between PostgreSQL and MongoDB.

| Section | What it shows |
| --- | --- |
| Overview | Both connections, the loaded dataset, recent requests, index changes and benchmarks |
| Query Workspace | Schema, editor, Run (`Ctrl+Enter`), Analyze (`Ctrl+Shift+Enter`), Explain, results, plan, profile, raw response and index recommendations |
| Execution Plans | The plan tree, each step's details and signals |
| Index Advisor | Recommendations with evidence, and the index controls |
| Benchmarks | Baseline and after, compared |
| Monitoring | Live database statistics |
| Schema Explorer | Columns, keys, indexes and sizes, or inferred MongoDB fields |
| Query History | Every request, searchable, with stored plans; saved queries |
| Demo Lab | Guided experiments and the interview mode |
| Settings | Limits, editor and benchmark defaults |

A typical session: open the workspace, run a query, press **Analyze** to see its plan and the advisor's recommendation, benchmark it, create the recommended index after reading the command, benchmark again, and compare. [docs/DEMO_GUIDE.md](docs/DEMO_GUIDE.md) walks through each Demo Lab experiment.

## Example queries

One customer's orders. Without a suitable index on `customer_id`, PostgreSQL may choose a sequential scan:

```sql
SELECT id, status, total_cents, ordered_at
FROM orders
WHERE customer_id = 42;
```

The same question in MongoDB, where the items are already inside each order:

```json
{ "find": "orders", "filter": { "customerId": 42 }, "projection": { "items": 0, "payments": 0 } }
```

A customer's latest orders, for which a suitable compound index may avoid a collection scan and a blocking sort:

```json
{ "find": "orders", "filter": { "customerId": 1 }, "sort": { "orderedAt": -1 }, "limit": 10 }
```

Write dates as `{ "$date": "2025-06-01T00:00:00Z" }`. The workspace's examples and the Demo Lab's scenario library hold 18 more.

## Benchmark results

From the development environment (PostgreSQL 16.15, Linux, 2 CPU cores, warm cache), using the Demo Lab's benchmarks: 3 warm-up and 20 measured runs, median database time. Your numbers will differ; the page always shows your own.

| Experiment | Dataset | Without index | With index |
| --- | --- | --- | --- |
| One customer's orders (`orders.customer_id`) | 10,000 orders | 0.44 ms | 0.030 ms |
| Who bought one product (`order_items.product_id`) | 10,000 orders | 0.73 ms | 0.059 ms |
| 20 largest orders (`orders.total_cents`) | 10,000 orders | 1.3 ms | 0.014 ms |
| One customer's orders | 100,000 orders | 4.9 ms | 0.067 ms |
| One customer's orders | 500,000 orders | 35 ms | 0.13 ms |

Each improvement was significant (Mann-Whitney U, p < 0.001). MongoDB benchmark integration tests subsequently passed against MongoDB 8.0.40. Detailed MongoDB timing measurements are not included in this table.

## REST API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health`, `GET /api/health/live` | Database reachability; process liveness |
| `GET /api/databases/:engine/schema`, `/operations` | Tables or collections, keys, indexes; what can be run |
| `POST /api/databases/:engine/query`, `/explain`, `/advise` | Run a query; get its plan; get index recommendations |
| `GET /api/indexes/:engine`, `POST .../prepare`, `POST .../apply` | List indexes; create or drop one in two confirmed steps |
| `POST /api/benchmarks`, `GET /api/benchmarks/:id`, `POST /api/benchmarks/compare` | Start, follow and compare benchmarks |
| `GET`, `DELETE /api/benchmarks?tag=` | Stored benchmarks by tag |
| `GET /api/history`, `GET /api/history/:id/plan`, `DELETE /api/history/:id` | History with filters and pages; a stored plan |
| `GET`, `POST`, `DELETE /api/saved-queries` | Saved queries |
| `GET /api/monitoring/:engine?window=15m` | Statistics and rates |

`:engine` is `postgres` or `mongodb`. Every error has the shape `{ "error": { "code", "message", "requestId" } }`. [docs/QUERY_ENGINE.md](docs/QUERY_ENGINE.md) documents requests, responses and error codes.

## Benchmark methodology

1. Check that the database is up and that the chosen dataset is loaded.
2. Run the query once with `EXPLAIN ANALYZE` (or `executionStats`) to validate it and record its plan.
3. Run 0 to 20 warm-up runs, not counted, then 5 to 100 measured runs, one after another.
4. Compute minimum, maximum, mean, median, sample standard deviation, coefficient of variation and the 95th percentile (linear interpolation, the NumPy default).
5. Fingerprint the result with SHA-256, so a rewrite can be checked for the same rows.

A comparison refuses benchmarks that differ in database, kind of time, settings, dataset or database version. It reports the median difference, percentage change and speedup, and calls a change faster or slower only when a two-sided Mann-Whitney U test gives p < 0.05. Benchmarks and index changes never overlap, and monitoring pauses while a benchmark runs. Only warm-cache performance is measured. [docs/BENCHMARKING.md](docs/BENCHMARKING.md) has the formulas and limitations.

## Testing

```powershell
npm run typecheck
npm run lint
npm test                        # unit and API tests, no database needed
npm run test:integration        # real databases: npm run setup first
npm run build                   # page and server
docker compose config --quiet   # validates docker-compose.yml
```

### Latest integration results

Verified on Windows with Docker Desktop, PostgreSQL 17.12 and MongoDB 8.0.40 on December 30, 2026.

| Suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Server integration | 335 | 0 | 2 |
| Dataset integration | 23 | 0 | 0 |
| **Total** | **358** | **0** | **2** |

Both production builds and Docker Compose configuration validation completed successfully. The scripts unit suite also passed all 26 tests.

The integration setup uses isolated test databases named `qlens_integration_test` in both engines. The 129-test security suite covers cases including writes hidden in CTEs and under `EXPLAIN`, server file access, MongoDB `$where`, `$out` and `$merge`, index-name injection, and forged confirmation tokens. Regression coverage includes index ownership, stale index records, dataset reloads and bounded query results.

Two optional Playwright scripts drive the page: `e2e/ui_check.py` checks interface actions, and `e2e/demo_workflow.py` runs the demonstration workflow. Both are intended for a separate database, `qlens_e2e`, as their headers explain. See [docs/TEST_REPORT.md](docs/TEST_REPORT.md) for test details.

## Known limitations

- Single user, localhost only, no sign-in. The server refuses to listen on other addresses or answer other host names.
- Benchmarks measure warm-cache performance on one computer; they do not predict production behaviour under concurrent load.
- The advisor considers one query at a time and suggests plain B-tree indexes only: no partial, expression or covering indexes.
- Monitoring samples only while its page is open, and the application user sees only its own statements in `pg_stat_statements`.
- A running query cannot be cancelled from the page; it ends at its time limit.
- Browser checks supplement the automated unit and integration suites.
- The workspace JavaScript bundle is relatively large; the production build reports a chunk-size warning.
- Desktop layout; narrower than about 1000 px it gets cramped.

## Future improvements

- Automate integration testing against both database engines with GitHub Actions.
- Reduce the workspace bundle size through code splitting.
- Recommend indexes across a workload, from `pg_stat_statements`, rather than one query at a time.
- Partial, expression and covering index suggestions, with estimated size and write cost.
- Cancel a running query from the page (`pg_cancel_backend`, `killOp`).
- Share the API types between client and server as one workspace package.
- Cold-cache benchmarks in a disposable container.

## Troubleshooting

**Data safety:** `npm run db:destroy` removes database data. Back up anything you need before using it.

| Symptom | Fix |
| --- | --- |
| `Copy .env.example to .env first` | Run `npm run setup`, or `Copy-Item .env.example .env` |
| `ports are not available` or `address already in use` | Change `POSTGRES_PORT`, `MONGO_PORT` or `SERVER_PORT` in `.env` |
| `28P01` (PostgreSQL) or `18` (MongoDB) on the page | The password in `.env` no longer matches the data volume. Restore it, or run `npm run db:destroy` and `npm run setup` |
| A container never becomes healthy | `npm run db:logs` |
| `403 FORBIDDEN_HOST` | Open QLens as `http://127.0.0.1:5173` or `http://localhost:5173` |
| A benchmark stops with `DATASET_MISMATCH` | Choose the loaded dataset, as the message offers |
| The index controls are off, or History says "In memory only" | Check that `.env` has every line from `.env.example`, run `npm run db:seed`, and restart `npm start` |
| Monitoring says `pg_stat_statements` is not loaded | `npm run db:up` (recreates the container with it), then `npm run db:seed` |

The init scripts in `database/*/init` run only when a data volume is empty. After changing a database name, user or password in `.env`, run `npm run db:destroy`, then `npm run setup`.

## Documentation

| Document | Contents |
| --- | --- |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Structure, modules and design decisions |
| [LEARNING_GUIDE.md](docs/LEARNING_GUIDE.md) | How the whole project works, with code excerpts |
| [INTERVIEW_GUIDE.md](docs/INTERVIEW_GUIDE.md) | Introductions, demo script, trade-offs and 45 questions with answers |
| [DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) | Schemas, generator, users and scenarios |
| [QUERY_ENGINE.md](docs/QUERY_ENGINE.md) | Query validation, limits and error codes |
| [EXECUTION_PLANS.md](docs/EXECUTION_PLANS.md) | Reading plans and their signals |
| [INDEX_ADVISOR.md](docs/INDEX_ADVISOR.md) | Every recommendation rule |
| [BENCHMARKING.md](docs/BENCHMARKING.md) | Method, formulas and limitations |
| [DEMO_GUIDE.md](docs/DEMO_GUIDE.md) | The Demo Lab and the interview demo |
| [TEST_REPORT.md](docs/TEST_REPORT.md) | Test commands, results and open verification |
| [IMPLEMENTATION_REPORT.md](docs/IMPLEMENTATION_REPORT.md) | Final feature list, results and remaining blockers |
| [BUILD_LOG.md](docs/BUILD_LOG.md) | What each phase built and how it was tested |

## Author

Kshetragna — [GitHub](https://github.com/kshetragna-p)
