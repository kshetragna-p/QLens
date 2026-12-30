# Interview guide

How to present QLens and answer questions about it. Everything here describes the code in this repository; where something has not been verified, it says so. Read [LEARNING_GUIDE.md](LEARNING_GUIDE.md) first.

## 30-second introduction

> QLens is a local tool I built for understanding why a database query is slow. You run a query against PostgreSQL or MongoDB, it shows the database's real execution plan as a tree, a set of fixed rules reads that plan and recommends an index with the exact reasoning, and a benchmark measures the query twenty times before and after the index and tells you whether the difference is statistically real. It's React and TypeScript on the front, Node and Express on the back, with the native database drivers and no ORM. On my demo data, one recommended index took a customer-orders query from 35 milliseconds to 0.13 on 500,000 orders.

## 2-minute technical explanation

> The system is a modular monolith: one Express server, divided into routes, controllers, services and adapters, with dependencies pointing one way. Only the adapters touch the drivers, so the HTTP tests replace a database with a small fake.
>
> The hard part is that it runs queries users type. So it has layers. PostgreSQL's own parser, compiled to WebAssembly, checks the query is a single SELECT, walking the whole tree because a DELETE can hide inside a CTE or under EXPLAIN. Then it runs as a role that can only SELECT, inside a read-only transaction that's always rolled back, with a statement timeout, and the session is reset before the connection goes back to the pool. MongoDB has no parser to borrow, so I check every key against allow-lists and refuse `$where`, `$out` and `$merge` anywhere.
>
> Plans come from `EXPLAIN ANALYZE` and MongoDB's `executionStats`. I parse both into one model. PostgreSQL reports inclusive per-loop times, so I multiply by loops and subtract children to get each step's own time.
>
> The advisor is deterministic. For a selective sequential scan on a big enough table, it looks at the parse tree to find equality columns, range columns and sort columns, orders them equality first, then sort or range, checks no existing index already covers it, and builds the command with quoted identifiers. Creating it takes a second request with a single-use token, run as a separate user that can only manage indexes.
>
> Benchmarks take warm-up runs, then repeated runs, and compare medians with a Mann-Whitney U test, because timings are skewed, not normal. A SHA-256 fingerprint confirms both versions returned the same rows. History, benchmarks and saved queries are stored in PostgreSQL by another separate user.

## 5-minute live demo script

Start everything beforehand: `npm run db:up`, `npm start`, open <http://127.0.0.1:5173>. Run `npm run lab:reset` so no QLens index exists. The **Interview demo** mode in the Demo Lab has the same seven stages with a timer.

| Time | Do | Say |
| --- | --- | --- |
| 0:00 | Overview | "Both databases are connected; this is a generated shop with 10,000 orders, the same data in PostgreSQL and MongoDB." |
| 0:30 | Schema Explorer, `orders` | "Primary key and the foreign keys. There's no index on `customer_id`. That's deliberate." |
| 1:00 | Workspace: `SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42`, press Analyze | "Analyze runs it once with `EXPLAIN ANALYZE` and draws the plan." |
| 1:30 | Execution plan tab, select the Seq Scan | "It read all 10,000 rows to return 30. The signal says it kept 0.3% of what it read. That's the bottleneck." |
| 2:00 | Recommendation panel | "The rule: a selective scan, on more than 1,000 rows, equality on `customer_id`, no index starting with it. It shows the trade-offs and the exact command." |
| 2:30 | Benchmarks: baseline, 20 runs | "Twenty measured runs after three warm-ups, timed by the database itself." |
| 3:00 | Create the index, read the confirmation, confirm | "The server generated this command; the page can't send SQL to the index endpoint. It runs as a user that can only manage indexes." |
| 3:30 | Analyze again, then benchmark again | "Now it's a Bitmap Index Scan reading 30 rows." |
| 4:00 | Compare | "Median about 0.44 to 0.03 milliseconds here, p below 0.001, and the fingerprints match, so it's the same answer, faster. On 500,000 orders it was 35 to 0.13 milliseconds." |
| 4:30 | History, then reset | "Every run is recorded with its plan. Reset drops only indexes QLens created." Switch to MongoDB if time allows: same query, `COLLSCAN` versus `IXSCAN`. |

Have a fallback: if a container is down, the page says so per database and the rest keeps working. That is itself worth showing.

## Architecture walkthrough

```
Browser (React) ─/api─► Vite proxy ─► Express (127.0.0.1:4000)
   middleware: request id, host check, JSON only, 100 kB
   routes → controllers (Zod) → services → adapters
        ├── qlens_app    read only ──► PostgreSQL shop   /  MongoDB qlens
        ├── qlens_maint  indexes   ──► PostgreSQL shop   /  MongoDB qlens
        └── qlens_meta   own data  ──► PostgreSQL qlens_meta
```

Walk it in this order: `server/src/index.ts` creates every object in one place (the composition root) and `app.ts` builds the Express app from them, which is what Supertest uses. Then follow one query: controller, `QueryService`, the concurrency limiter (5 per database, then 429), the adapter, the read-only session, the cursor. Then the plan parser, the advisor, the benchmark service, and the metadata store. On the client, the workspace state is a React context per database, and pages are hash-routed sections.

## Key decisions and trade-offs

| Decision | Why | Cost |
| --- | --- | --- |
| Modular monolith | One developer, one machine; no network failures between parts | Can't scale parts separately (not needed here) |
| Native drivers, no ORM | The tool is about the exact query the database gets | More code for mapping rows and errors |
| PostgreSQL's real parser (`libpg-query`) | Validation agrees exactly with the database; catches writes in CTEs | A WebAssembly dependency; parse cost (milliseconds) |
| Defence in depth for queries | Any single layer can have a bug | More moving parts to test |
| Three database users | Least privilege: the query user cannot write; the index user cannot read QLens's records | More setup in the seed scripts |
| Rule-based advisor | Deterministic, explainable, testable against captured plans | Misses what the rules don't cover; one query at a time |
| Two-step index changes with a token | A human confirms the exact generated command | One extra request |
| Mann-Whitney U, medians | Timings are skewed; no normality assumption | Less power than a t-test on truly normal data |
| History in PostgreSQL, rows never stored | Survives restarts; no copy of data in a second place | Needs a metadata user; in-memory fallback otherwise |
| App on the host, databases in Docker | Fast reload while developing; one command starts databases | Two things to start; Node required on the host |
| Polling instead of WebSockets for benchmarks and monitoring | Simple, works through the Vite proxy, enough at 10 s or 0.5 s intervals | A little wasted traffic |

## Challenges actually encountered

From [BUILD_LOG.md](BUILD_LOG.md). Each one was found by a test or a manual check, fixed, and covered by a regression test.

1. **`COPY orders TO STDOUT` crashed the server.** COPY uses protocol messages `pg-cursor` had no handler for, and the error was thrown outside any `try/catch`. The cursor now handles them and rejects the statement.
2. **One huge value crashed the server.** `SELECT repeat('x', 600000000)` is one row, so a row limit didn't help. Replies are now cut off at 32 MB in the driver, and values are shortened for display.
3. **PostgreSQL restarting mid-query crashed the server.** `pg`'s pool listens for errors only on idle connections. The query runner now attaches an error listener while it holds one.
4. **QLens never connected to MongoDB if MongoDB was down at startup.** After a failed first connection the driver's client stays closed. Each attempt now creates a new client. It had been there since Phase 1, hidden because every outage test started with a working connection.
5. **Parallel workers looked like repeated scans.** Below a `Gather`, `loops` counts worker processes, not repetitions.
6. **MongoDB SBE statistics came from the wrong stage**, because several low-level stages share one `planNodeId`.
7. **`Ctrl+Enter` right after a paste ran the previous query.** The shortcut read React state one render behind; it now reads the editor.
8. **Two monitoring samples milliseconds apart** (React's development double effect) produced rates like 125 commits per second. Concurrent requests now share one sample, and samples under half an interval apart give no rate.
9. **`pg_stat_statements` drops leading comments**, so QLens's own monitoring queries couldn't be filtered out. The marker now sits inside the statement.
10. **Seeding a test database overwrote the MongoDB role's privileges** for the working database. The role is now merged per database.
11. **Integration tests could drop the user's own demo indexes.** PostgreSQL integration tests now create, seed and drop a database of their own.
12. **No sign-in meant other websites could reach the API** through DNS rebinding or cross-site form posts. The server now refuses other host names and non-JSON POSTs.

## Limitations

- Single user, localhost, no authentication, by design.
- **MongoDB has not been run against a real server in my environment.** The MongoDB code is covered by unit tests with constructed plans and by 84 integration tests that need a running MongoDB; those are written but were not executed where I developed it.
- Warm-cache benchmarks on one machine; no concurrency or cold-cache measurement.
- The advisor sees one query, suggests B-tree indexes only, and ignores write cost beyond a warning.
- Monitoring only while the page is open; no alerts.
- No query cancellation from the page; the time limit ends it.
- No component tests for React; a Playwright script covers the UI.

## How it would scale

- **More users:** add authentication, run the server behind a reverse proxy, and give each user their own connection limits. The concurrency limiter would become per user.
- **Bigger databases:** the cursor and row limits already bound memory; `EXPLAIN ANALYZE` on long queries would need cancellation (`pg_cancel_backend`, `killOp`) and background jobs like benchmarks.
- **Workload advice:** read `pg_stat_statements` and MongoDB's profiler, group queries by shape, and recommend indexes that serve many queries, weighing write overhead. Validate with hypothetical indexes (`hypopg`) before creating any.
- **Long benchmarks:** move them to a job queue with a worker process, so the API stays responsive and jobs survive restarts.
- **History volume:** partition `query_history` by month, and keep plans in compressed JSON.

## Interview questions and answers

### DBMS and indexing

**1. What is an index, and why does it make a lookup faster?**
A separate sorted structure, in PostgreSQL and MongoDB a B-tree, mapping key values to row locations. A lookup descends the tree in O(log n) steps instead of reading every row. In QLens, `customer_id = 42` went from reading 10,000 rows to reading 30.

**2. Why not index every column?**
Each index must be updated on every insert, update and delete, takes disk and memory, and gives the planner more options to consider. QLens warns about write cost in every recommendation and recommends nothing for tables under 1,000 rows.

**3. When does PostgreSQL ignore an index that exists?**
When the planner estimates a sequential scan is cheaper, usually because the condition matches a large share of rows. The scenario "Delivered orders" matches about 90% of orders, so reading the table in order beats thousands of random page fetches. QLens's advisor writes a note (`PG_UNSELECTIVE_SCAN`) instead of a recommendation there.

**4. How do you order the columns of a compound index?**
Equality columns first, then either the sort columns or one range column. A B-tree is sorted by the first column, then the second within it, so after equalities the remaining entries are already in sort order. After a range, they aren't. QLens implements this (MongoDB calls it ESR: Equality, Sort, Range), and `index-coverage.ts` knows an index on `(a, b)` also serves `WHERE a = ?`.

**5. What is selectivity?**
The fraction of rows a condition keeps. QLens treats a scan that keeps at most 10% of what it read, and avoids at least 1,000 rows, as selective enough to deserve an index.

**6. What's the difference between an Index Scan, a Bitmap Index Scan and an Index Only Scan?**
An Index Scan follows each index entry to the table immediately. A Bitmap Index Scan collects matching locations first, sorts them by page, then reads each page once: better when many rows match. An Index Only Scan answers from the index alone when it holds every needed column and the visibility map says the pages are all-visible. QLens's plan view names each, and shows heap fetches for Index Only Scans.

**7. Why did the 500,000-order scan become parallel?**
At that size the planner estimated that splitting the scan across worker processes, gathered at a `Gather` node, was cheaper. The parser counts loops below `Gather` as processes, not repetitions.

**8. Embedding versus referencing in MongoDB: what did you choose?**
Order items and payments are embedded in each order, since they're always read with the order and never alone. Customers and products are referenced by ID, since they're shared and change independently. PostgreSQL keeps all six tables normalized. This is in DATABASE_DESIGN.md.

**9. What is a covering index, and does QLens suggest them?**
One that contains every column the query needs, so the table isn't read. QLens shows Index Only Scans in plans but doesn't recommend `INCLUDE` columns; that's a listed future improvement.

### SQL and execution plans

**10. What does `EXPLAIN ANALYZE` do that `EXPLAIN` doesn't?**
`EXPLAIN` shows the plan and estimates without running the query. `ANALYZE` runs it and adds actual rows, loops and times; `BUFFERS` adds pages hit in cache and read. Because ANALYZE executes the statement, QLens only allows it on validated SELECTs inside a read-only transaction.

**11. How do you compute a node's own time?**
PostgreSQL reports `Actual Total Time` per loop and inclusive of children. Multiply by loops, then subtract the children's inclusive times. CTEs that are materialized are excluded, because their time is reported where they're first used. A unit test checks own times sum to the root for every captured plan.

**12. What does it mean when estimated rows and actual rows differ a lot?**
The planner's statistics are off, so it may choose the wrong join or scan. QLens flags a large ratio as `PG_ROW_ESTIMATE` and suggests running `ANALYZE`.

**13. How does QLens decide a query is read-only?**
It parses the SQL with PostgreSQL's parser, requires exactly one statement of type SELECT, EXPLAIN or SHOW, and walks the whole tree, rejecting any nested statement that isn't a SELECT, `SELECT INTO` and `FOR UPDATE`. String matching would reject `SELECT 'DELETE'` and miss a DELETE inside a CTE.

**14. Why is the validator not enough on its own?**
A validator can have a bug, and a SELECT can call a function with side effects. So the query also runs as a SELECT-only role, inside `BEGIN TRANSACTION READ ONLY`, always rolled back, using the extended protocol (one statement), with a `statement_timeout`.

**15. What are joins in a plan, and which did you see?**
Nested loop (for each outer row, look up inner rows: good with an index on the inner side), hash join (build a hash table of one side), merge join (both sides sorted). In experiment 2 the plan first reads all of `order_items`; after indexing `product_id` it becomes nested loops with index lookups on both sides.

**16. How do you get the top 20 rows by a column efficiently?**
An index on that column lets PostgreSQL read the first 20 entries and stop, instead of sorting the whole table. Experiment 3 measured 1.3 ms to 0.014 ms for the 20 largest orders. The rule is `PG_SORT_LIMIT`.

### MongoDB

**17. How does MongoDB choose a plan?**
It finds candidate indexes for the filter and sort, runs them briefly in a trial, keeps the first to produce enough results, and caches the winner for that query shape. Losing plans appear as `rejectedPlans` in explain; QLens shows them.

**18. What do `totalDocsExamined`, `totalKeysExamined` and `nReturned` tell you?**
How much work was done versus returned. 10,000 documents examined to return 30 means a collection scan. QLens's `MONGO_EXAMINED_RATIO` rule fires when examined exceeds returned tenfold and at least 1,000 were examined.

**19. What is a blocking sort?**
A `SORT` stage that must read every matching document before returning the first, because no index provides the order. It's limited in memory. QLens recommends an index whose keys provide the sort after the equality fields.

**20. How do you stop a MongoDB query from writing?**
The user has only the `read` role. Before that, the validator allows only `find`, `countDocuments` and `aggregate`, checks every key at every depth against allow-lists of 22 filter operators and 24 stages, and refuses `$out`, `$merge`, `$where`, `$function`, `$accumulator`, and `system.*` collections. Every command carries `maxTimeMS`.

**21. Why are MongoDB timings at 1 ms resolution, and how does QLens handle it?**
`executionTimeMillis` is reported in whole milliseconds. Fast queries then read as 0 ms. When both medians are 0, the comparison's verdict is "below resolution"; when only one is, it says why a percentage or speedup can't be computed. Application time (measured with `performance.now()`) is the alternative for such queries.

### REST APIs and Node.js

**22. Why is starting a benchmark a 202?**
It runs for up to 180 seconds. The API accepts it, returns an ID, and the page polls `GET /api/benchmarks/:id` for progress. A second benchmark, or an index change, during it gets 409.

**23. How are errors returned?**
One shape, `{ error: { code, message, requestId } }`, from a single error handler. Codes like `INVALID_QUERY` (400), `QUERY_REJECTED` (422), `TOO_MANY_QUERIES` (429), `DATABASE_UNAVAILABLE` (503) and `QUERY_TIMEOUT` (504). Driver messages are mapped, never forwarded raw, so credentials can't leak.

**24. Why validate with Zod?**
One schema gives runtime validation and the TypeScript type. Body schemas are strict, so an unknown field is rejected rather than silently ignored.

**25. How does the server avoid blocking the event loop?**
All database work is asynchronous I/O. Results are read in cursor batches, bounded at `maxRows + 1` rows and 5 MB, and benchmark runs are sequential awaits, so other requests interleave.

**26. Why `maxRows + 1`?**
To know whether more rows existed without reading them all: if the extra row arrives, the result is marked truncated.

**27. How do you stop one slow query from starving the server?**
A concurrency limiter allows 5 queries per database and answers 429 to the sixth, so health checks and other pages keep their connections. Each query has a statement timeout, plus a watchdog one second later that destroys the connection if the database stops replying.

**28. How does the server shut down?**
On SIGTERM or SIGINT it stops accepting connections, then closes monitoring, both database adapters, the maintenance connections and the metadata store, with a time limit (`SHUTDOWN_TIMEOUT_MS`). This was tested on the compiled server.

### React and frontend

**29. How is state organized?**
React contexts: one for the workspace (query, results, plan, advice, per database), one for server health split into two contexts so pages that only need status don't re-render on every health payload, and one for settings. No state library; the state is small.

**30. How did you make sure the page doesn't re-render constantly?**
Memoized context values and callbacks, and the health split above. The audit measured zero re-renders of the idle workspace over 16 seconds.

**31. Why React Flow for plans?**
Plans are trees of up to hundreds of nodes; React Flow gives pan, zoom, selection and keyboard access. Layout is a small, unit-tested function, so positions are deterministic.

**32. How does the page talk to the API without CORS?**
Vite's dev server proxies `/api` to the Express server, so the browser sees one origin.

### Docker

**33. What does Docker Compose do here?**
Starts PostgreSQL 17 and MongoDB 8.0 with pinned images, named volumes for data, health checks, and ports published on 127.0.0.1 only. Init scripts create the read-only users the first time a volume is empty. `npm run db:up` waits until both are healthy.

**34. Why isn't the Node app in a container?**
For development speed: editing code reloads instantly on the host. The trade-off is that Node must be installed. Containerizing it would mean a Dockerfile and connecting to the database services by name instead of `127.0.0.1`.

**35. Where do passwords live?**
In `.env`, copied from `.env.example`, ignored by Git. Compose stops with a message if a variable is missing. The example values are local-only.

### Security

**36. The server has no login. What stops another website from using it?**
It listens on loopback only. Requests with a `Host` header other than localhost get 403, which defeats DNS rebinding. POST bodies must be `application/json`, which a cross-site form can't send without a CORS preflight the server doesn't approve.

**37. How do you prevent SQL injection in index creation?**
The client never sends SQL. It sends a structured request (table, columns, direction); the server validates names against patterns and the catalog, quotes every identifier with doubled quotes, and generates the command. Then a single-use token, valid two minutes, must come back to run it.

**38. What stops QLens from dropping an index it didn't create?**
Three checks: the name starts with `qlens_`, the change log says QLens created it with these same key columns, and the catalog says it doesn't back a constraint. The log has to stay truthful, which a real failure taught me: reloading the dataset dropped indexes behind QLens's back, so a stale "create" could vouch for a same-named index someone made later. Now any index the log claims but that no longer exists is recorded as removed, both by the reload script and whenever the server looks.

**39. How did you test security?**
127 attacks through the real API against a real PostgreSQL: writes in CTEs and under EXPLAIN, server file access (`pg_ls_dir`, `lo_import`), `CREATE EXTENSION dblink`, `SELECT INTO`, `FOR UPDATE`, multiple statements, null bytes, MongoDB `$where`, `$out`, `$lookup` into `admin.system.users`, identifier injection in index names, token reuse, hostile history input. Then a snapshot compares data fingerprints, tables, indexes, functions, roles and settings with before.

### Testing

**40. What's your test strategy?**
605 unit and API tests need no database: parsers against captured plans, advisor rules, statistics against SciPy, validators, and every route with fake adapters. Integration tests run against real databases: 265 PostgreSQL ones passed in my environment; 84 that need MongoDB couldn't run there. A Playwright script exercises the UI. Lint, type checks, builds and `docker compose config` run too.

**41. How do you keep tests from damaging the demo data?**
PostgreSQL integration tests create, seed and drop their own database, `qlens_integration_test`. The browser check refuses to run unless the server uses `qlens_e2e`. I verified the working database was unchanged after full runs.

**42. How did you verify the statistics?**
Percentiles match NumPy's default (type 7), and the Mann-Whitney U implementation matches SciPy's `mannwhitneyu(method="asymptotic")` on four cases, including ties.

**43. Why fixtures captured from a real database instead of mocks?**
Plans have structure that's easy to get wrong by hand. The 16 PostgreSQL plan fixtures were captured from PostgreSQL 16.15 by a script that can recapture them. The MongoDB fixtures are constructed from the documented format and labelled as such.

### System design

**44. How does the benchmark make a fair comparison?**
Warm-up runs, then runs one after another; the same settings, dataset and database version required on both sides, otherwise the comparison refuses; database time from the engine itself; medians and p95 rather than a mean; a non-parametric test; and a result fingerprint to prove the same rows came back. Monitoring pauses during benchmarks so it doesn't interfere.

**45. If you rebuilt it for a team, what would change first?**
Authentication and per-user limits, the server in a container, background jobs for benchmarks, and running the MongoDB integration tests in CI against a real server. The module boundaries already separate HTTP from logic from drivers, so those changes stay local.

## Follow-up questions to expect

- "Show me the code for X." Know where: `validators/sql-statement.validator.ts`, `adapters/postgres/read-only-session.ts`, `plans/postgres-plan-parser.ts`, `advisor/postgres-advisor.ts`, `benchmark/statistics.ts`.
- "What would you do differently?" Share API types between client and server from the start, and get a real MongoDB into the test environment early.
- "Is any of it AI?" No. The advisor is fixed rules with constants you can read.
