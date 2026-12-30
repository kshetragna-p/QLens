# Build log

Newest phase first. Record what was built, how it was tested, and what is still open.

## Fixes from the laptop run with real containers (2026-12-23)

Four integration tests failed on Windows with PostgreSQL 17.12 and MongoDB 8.0.40. [TEST_REPORT.md](TEST_REPORT.md#fixes-after-the-laptop-run-2026-12-23) has the evidence for each cause.

### Changed

- **MongoDB integration tests run in `qlens_integration_test`**, like PostgreSQL's. The global setup seeds it, adds a test copy of the app user (MongoDB users sign in against one database), and removes the database, the user and the shared roles' privileges on it afterwards. If MongoDB is down, it says so and the PostgreSQL tests still run.
- **Index ownership checks that the log is current.** An index counts as QLens's only if its key columns equal those logged at creation (`InspectedIndex.columns`, from `pg_index` or the MongoDB key pattern; null for expression, partial, sparse, INCLUDE or non-B-tree indexes). An index the log claims but that no longer exists is recorded as removed (`IndexMaintenance.recordRemoved`) when the server lists indexes or prepares a drop, and by `npm run db:seed` and `db:reset`, which drop every index.
- The `mongodb-query` assertion includes `partial` and `sparse`, part of the schema API since Phase 5.
- The large-result test measured PostgreSQL materializing `generate_series` in `FROM` to disk. It now measures QLens's early stop with two streaming queries and a tighter limit (2 s; 26 and 66 ms measured), plus a bounded-result check for the materializing form. QUERY_ENGINE.md explains the difference.

### Verified here

Typecheck, lint, 610 unit tests, builds; PostgreSQL integration 257 server and 14 dataset, working database unchanged. MongoDB tests could not run here.

## Finalization (2026-12-23)

Packaging and documentation for a locally runnable portfolio project. No feature changes. [IMPLEMENTATION_REPORT.md](IMPLEMENTATION_REPORT.md) summarizes the result; [TEST_REPORT.md](TEST_REPORT.md) lists each check.

### Added

- **Simple commands:** `npm run setup` (creates `.env` if missing, starts the databases, seeds the small dataset), `npm start`, `npm stop`, `npm run db:restart`, `npm run lab:reset` (drops every index QLens created and the Demo Lab's benchmarks, through the running server; history and saved queries are kept; reports a stopped server or an unreachable database instead of failing silently).
- `scripts/setup.mjs` (checks the Node version), `scripts/reset-lab.mjs`.
- `e2e/demo_workflow.py`: the 12-step demonstration in a browser, guarded to `qlens_e2e` like the browser check.
- `.gitignore` rewritten for a public repository; `.vscode/extensions.json`.
- README rewritten for GitHub; new LEARNING_GUIDE.md, INTERVIEW_GUIDE.md and IMPLEMENTATION_REPORT.md.

### Verified

From a fresh unzip: `npm ci`, typecheck, lint, 605 unit tests, builds, `docker compose config`, 265 PostgreSQL integration tests, `npm start` and `Ctrl+C`, `check:health`, `db:inspect`, `lab:reset` with the server stopped. With the server on `qlens_e2e`: the demo workflow 19 of 19 (10.8× faster, p < 0.001, same rows) and the browser check 127 of 127. Secret scan of the package: only the local-only defaults in `.env.example`.

### Fixed

- `lab:reset` reported "no QLens index to drop" for a MongoDB that was not running. It now says the database was skipped and why.

### Still open

MongoDB and the Docker commands could not run here; TEST_REPORT.md lists the steps for your laptop.

## Pre-interview audit (2026-12-23)

A review of the whole project for correctness, security, reliability and maintainability. No new features. [TEST_REPORT.md](TEST_REPORT.md) has the commands, every result, and what still needs a real MongoDB.

### Changed

- **PostgreSQL integration tests run in a database of their own**, `qlens_integration_test`, created, seeded and dropped by a Vitest global setup. Before, two test files dropped every `qlens_` index in the working database, yours included.
- **The browser check runs only against `qlens_e2e`.** `npm run db:seed` now creates a PostgreSQL database that does not exist yet, so `POSTGRES_DB=qlens_e2e npm run db:seed small postgres` prepares it.
- **Seeding MongoDB keeps other databases' rights.** Seeding a test database used to replace the privileges of the shared maintenance and monitoring roles, which would have disabled index controls and monitoring on `qlens` after the dataset tests. The monitoring grant also finds the app user wherever it was created.
- **Three protections for a server without sign-in:** requests addressed to host names other than localhost get 403 (DNS rebinding); every POST must be JSON, 415 otherwise (cross-site requests); `SERVER_HOST` accepts loopback addresses only.
- Query, explain and advise bodies refuse unknown fields. A benchmark of anything but a valid read is refused with 422 before it starts.
- A connection lost during a history write can no longer end the process, and is discarded rather than reused.
- Server health has its own React contexts, so pages no longer re-render on every 5-second check.
- Overview's benchmark card and Monitoring's activity note corrected; focus rings on charts and panel resize handles.
- New tests: the security suite (127 attacks on the real API, ending with a snapshot of data, metadata, indexes, functions, roles and settings), protections and role merging in unit tests, monitoring figures checked against PostgreSQL itself.
- No new dependencies. No new `.env` lines.

### Results

| Check | Result |
| --- | --- |
| Type check, lint, client and server builds, `docker compose config` | Pass |
| Unit and API tests | 605 of 605 pass (483 server, 96 client, 26 dataset) |
| Integration tests that need PostgreSQL only | 265 of 265 pass (252 server, 13 dataset) |
| Integration tests that need MongoDB | 84, **not run**: MongoDB is unavailable here |
| Browser check on `qlens_e2e` | 127 of 127 pass, twice |
| PostgreSQL stopped under the compiled server | 503 while down, recovers, no crash, clean shutdown |
| Working database after the full integration run, twice | Unchanged, including a canary index |

### Open

- [ ] On the laptop: `npm ci`, `npm run db:up`, `npm run db:seed`, `npm run test:integration`. **The audit is complete when 349 pass** (328 server, 21 dataset; 2 more skipped by design).
- [ ] After that run, check that Index Advisor's controls and MongoDB monitoring still work, which confirms the role fix.
- [ ] Demo Lab experiments 4 and 5 on MongoDB.

## Phase 8: persistent history, database monitoring and the Demo Lab (2026-12-22)

### Built

- **QLens's own records in PostgreSQL.** New `qlens_meta` tables: `query_history`, `plan_snapshots`, `benchmark_results`, `saved_queries` and `monitoring_samples`, written by a new metadata user (`qlens_meta`) that can touch nothing else. `MetadataStore` has a PostgreSQL implementation and an in-memory fallback, used and labelled when the user is not configured
- **Query history**: every run, explain, analysis and finished benchmark, with engine, query text, time, status (succeeded, failed, cancelled), duration and **what measured it** (QLens round trip or database time), database time, row count, the metrics in the response, error, a stored plan for explains and analyses, and a link to the stored benchmark. Result rows are never stored. The newest 10,000 entries are kept. Server-side search, filters and pages; delete one entry or all of one database; open a stored plan in Execution Plans; rerun; save as a named query
- **Saved queries**: `GET`, `POST` and `DELETE /api/saved-queries`, a name unique per database (409 otherwise). Save from the workspace toolbar or a history entry; run, open or delete them from Query History
- **Benchmarks are stored** without raw plan output, with an optional `tag`. `GET /api/benchmarks?tag=` (prefix with a trailing `:`), `DELETE /api/benchmarks?tag=`, `GET /api/benchmarks/dataset/:engine`. Comparison works on stored benchmarks after a restart
- **Monitoring**, a tenth section and `GET /api/monitoring/:engine?window=15m|1h|6h|24h`:
  - PostgreSQL: connections by state, database, table and index sizes, sequential and index scans, buffer hits, transactions, temp files and deadlocks, from `pg_stat_database`, `pg_stat_activity`, `pg_stat_user_tables`, `pg_statio_user_tables`, `pg_stat_user_indexes` and the size functions. `pg_stat_statements` when loaded, with the reason when not (not created, not loaded at start, other error)
  - MongoDB: `dbStats`, `$collStats` storage statistics, `$indexStats` and `serverStatus` opcounters, each reported unavailable on its own, as "not permitted" or "not supported"
  - Gauges and cumulative counters are labelled apart. Rates come from successive samples, never across a reset, a restart, a gap of more than three intervals, or samples under half an interval apart. The buffer hit ratio is per interval
  - Sampling every 10 s (`MONITORING_INTERVAL_MS`) only while the page is open, paused during benchmarks, 24 hours kept, at most 360 points returned per window, and the page polls every 10 to 60 s depending on the window
- **Demo Lab**, rebuilt: six guided experiments (sequential versus index scan, join with an index on the join key, sort with and without an index, MongoDB COLLSCAN versus IXSCAN, a MongoDB compound index, one query across dataset sizes). Each has the problem, schema, query, expected issue, baseline profiling and benchmark, the suggested index, creation only through the confirmation dialog, the optimized measurement, the measured comparison with the expected and the actual plan, possible reasons when it does not improve, the concept, and a reset. Progress is read from the server, so it survives reloads and restarts
- **Interview demo**: a five-minute script over experiments 1 to 5 with a timer, a checklist, seven stages with actions and talking points, and the current step highlighted
- The Phase 7 scenario list is kept as the **Scenario library** view
- `docs/DEMO_GUIDE.md`

### Changed

- **New `.env` lines**: `POSTGRES_META_USER`, `POSTGRES_META_PASSWORD` and the optional `MONITORING_INTERVAL_MS`. Copy them from `.env.example`.
- **Run `npm run db:up` once**: `docker-compose.yml` now starts PostgreSQL with `shared_preload_libraries=pg_stat_statements` (top-level statements, no utility statements), and Compose recreates the container. The data volume is kept.
- **Run `npm run db:seed` once**: it creates the metadata user, runs `CREATE EXTENSION IF NOT EXISTS pg_stat_statements` (a warning if it fails), and grants the MongoDB app user the `qlensMonitoring` role.
- The placeholder `query_history` table of Phase 2, never written to, is replaced by the new one.
- Ten sections: `Alt+0` opens the tenth. Monitoring sits after Benchmarks, so Schema Explorer, Query History and Demo Lab now open with the next digit (Alt+7, 8, 9) and Settings with Alt+0.
- The Demo Lab stays mounted when you leave it, like the workspace.
- Durations under 1 ms show two or three decimals: index lookups no longer read as "0.0 ms".
- No new dependencies.

### Test environment, and what it could not cover

| Item | How it was tested |
| --- | --- |
| PostgreSQL | **Real server**, version 16.15, all three dataset sizes for experiment 6, then small again. Restarted with `shared_preload_libraries=pg_stat_statements` to test the available state; the not-loaded state was tested before the restart |
| MongoDB | **Not running.** Monitoring with MongoDB down was tested in the browser. The MongoDB collector was tested against a fake database, including refused and unsupported commands. **`grantMonitoring`, the `qlensMonitoring` role and experiments 4 and 5 have not run on a real MongoDB** |
| Browser | Chromium, at 1440 by 900, 1280 by 720 and 1100 by 700 |
| Windows | Not tested |

### Results

| Check | Result |
| --- | --- |
| Type check, lint, production build | Pass. The build warns about the Monaco chunk size, as before |
| Unit and API tests | 583 of 583 pass (465 server, 96 client, 22 dataset) |
| Integration tests that need PostgreSQL only | 137 of 137 pass (124 server, 13 dataset), including the metadata store, the statistics collector, and the metadata user's grants |
| Integration tests that need MongoDB | 84 written (76 server, 8 dataset), 2 of them new for MongoDB monitoring. **None has been run on a real server** |
| Browser check | 127 of 127 pass, in two consecutive full runs on a restarted server |
| Console errors during the browser check | None |
| Graceful shutdown with monitoring and the metadata pool open | Completes in under 20 ms |

New in the browser check: the Monitoring section and `Alt+0`; saving a query from the workspace and refusing a duplicate name; server-side history filters, opening a stored plan, saving and deleting from an entry, pagination over more than 50 entries, saved queries run and deleted; Demo Lab experiment 1 from baseline to reset, including a cancelled confirmation that creates nothing and a reload that keeps the results; the interview checklist, timer and step highlight. Experiments 2, 3 and 6 were run in the browser separately: each changed its plan as expected and was faster with p < 0.001; experiment 6 measured 0.48, 4.9 and 35 ms without the index and 0.029, 0.067 and 0.13 ms with it, for 10,000, 100,000 and 500,000 orders.

### Bugs found by testing, and fixed

1. **Two samples taken milliseconds apart** when the page sent two first requests together (React's development double effect), giving rates such as 125 commits per second over "0 s". Requests now share one collection, and samples under half an interval apart give no rate.
2. **`pg_stat_statements` listed QLens's own monitoring and session queries.** A leading comment is dropped by the extension, so the marker now sits inside each statement, and utility statements are not tracked.
3. **Index lookups showed as "0.0 ms"** and a 15 times speed-up looked like a division by zero. Sub-millisecond durations get more decimals.
4. **At the large dataset the baseline plan was called unexpected**, because PostgreSQL parallelized the scan. A Parallel Seq Scan now counts as the sequential scan.
5. **The size chart spaced 10,000, 100,000 and 500,000 evenly**, which hid the linear growth it is meant to show. Its axes are now linear.
6. **Reset in the sizes experiment deleted the results it collects.** There it only drops the index; deleting results is a separate button.
7. **A visually hidden table caption deep in a long page made the whole document scrollable**, so scrolling to a step shifted the shell. Pages now clip their overflow.
8. **A 24-hour window returned 8,640 points on every poll.** Reports merge neighbouring points to at most 360, by total change over total time, and the hit ratio is recomputed rather than averaged.
9. **MongoDB's restart marker could flip** at a minute boundary, which would have blanked a rate. It now comes from the server's own clock and uptime in milliseconds.
10. The History tabs pointed at a panel that did not exist.
11. In the browser check itself: the cancel test raced a 1 ms query (it now benchmarks a 20 ms sleep), the error mark check did not wait for Monaco, and Demo Lab rows were toggled shut because the lab now stays mounted.

### Open

- [ ] Add the new `.env` lines, then run `npm ci`, `npm run db:up`, `npm run db:seed` and `npm run test:integration`. **Phase 8 is complete only when all 221 pass** (200 server, 21 dataset; 2 more are skipped by design).
- [ ] Open Monitoring with both databases up: MongoDB should show server statistics and index usage, not "Not permitted", and PostgreSQL should list statements from `pg_stat_statements`.
- [ ] Run Demo Lab experiments 4 and 5 on MongoDB, and the interview demo once end to end.
- [ ] Check the page in a Windows browser at the laptop's own resolution and scaling.
- Monitoring samples only while the section is open, so its charts have gaps for the time nobody looked.
- The application user sees statement text in `pg_stat_statements` for its own statements only.
- React components have no unit tests; `e2e/ui_check.py` exercises them in a browser.

## Phase 7: the QLens frontend (2026-12-22)

### Built

- A dark, desktop-first application shell: sidebar with nine sections, a header with the database selector and connection states, and a status bar with the server's uptime and each database's version and latency from the health check every 5 seconds. It opens in the Query Workspace. Inter for the interface, JetBrains Mono for queries, JSON and values, both bundled
- An original logo: a database cylinder seen through a lens
- **Overview**: both connections, the dataset's tables and collections with estimated counts and sizes, requests since the server started with a log-scale chart, recent index changes and the benchmarks the server keeps. Every number comes from an API response
- **Query Workspace**: resizable and collapsible schema, editor, output and recommendation panels, with saved sizes. Run, Analyze (measured plan, profile and advice in one request), Explain, Format, Copy and a row limit. Tabs for Results, Execution plan, Profile and Raw response, and a recommendation inspector that creates the recommended index after confirmation
- **Execution Plans**: the plan tree with full scans, index access and joins coloured, and every step naming its kind. The selected step's details, signals and raw JSON
- **Index Advisor**, **Benchmarks**: the Phase 5 and 6 views in the new shell, working on the workspace query
- **Schema Explorer**: columns, keys, foreign keys, indexes and sizes of each table, or the inferred fields and indexes of each collection, with exact counts on request
- **Query History**: a new server API, `GET` and `DELETE /api/history`, records every run, explain and analysis with the numbers its response carried. The page filters, searches, shows the details, copies, opens and repeats any entry
- **Demo Lab**: the 18 scenarios with Analyze, Open and Benchmark, and what each plan shows before and after its index
- **Settings**: row limit, query time limit, Explain mode, editor font size and wrapping, benchmark defaults, panel sizes, and the limits and operations the server reports
- Keyboard: `Ctrl+Enter`, `Ctrl+Shift+Enter`, `Shift+Alt+F`, `Alt+1` to `Alt+9`, `?` for the list. Tooltips on hover and focus, arrow keys in tab lists, focus moved to the heading on navigation, reduced motion respected
- `e2e/ui_check.py`: the optional browser check used to test this phase

### Changed

- **`Ctrl+Shift+Enter` now analyzes** (measured plan, profile and advice). It used to explain. Explain has its own button, and Settings chooses whether it measures.
- The Connections page is gone. Its information is in Overview and the status bar.
- QLens has one theme, a dark one. The light theme was removed.
- New client dependencies, all pinned: `react-resizable-panels` 4.27.7, `lucide-react` 1.95.0, `sql-formatter` 15.10.1, `@fontsource-variable/inter` 5.3.2, `@fontsource-variable/jetbrains-mono` 5.3.1. Run `npm ci`.
- No new environment variables and no new seeding.

### Test environment, and what it could not cover

| Item | How it was tested |
| --- | --- |
| PostgreSQL | **Real server**, version 16.15, small dataset |
| MongoDB | **Not running.** Every disconnected path was tested: the header, status bar, Overview, workspace, Schema Explorer, Demo Lab and Settings. The MongoDB views with a connected server **have not been seen** |
| Browser | Chromium, at 1440 by 900, 1280 by 720 and 1100 by 700 |
| Windows | Not tested |

### Results

| Check | Result |
| --- | --- |
| Type check, lint, production build | Pass. The build warns that the workspace chunk, mostly Monaco, is over 500 kB, as in earlier phases |
| Unit and API tests | 546 of 546 pass (445 server, 79 client, 22 dataset) |
| Integration tests that need PostgreSQL only | 131 of 131 pass (119 server, 12 dataset) |
| Integration tests that need MongoDB | 82 written (74 server, 8 dataset). **None has been run on a real server** |
| Browser check, every visible action against the real server | 98 of 98 pass, in four of five full runs. One run stopped on a 20 s wait for an analysis, straight after the dataset suites had reseeded PostgreSQL; the three runs after it passed |
| Console errors during the browser check | None |
| 1280 by 720 | No page scrollbars; panels fit |
| Below 1180 px wide | The sidebar collapses to icons, with names for screen readers and in tooltips |

The browser check covers: all nine sections by link and by `Alt+N`; the shortcut list by button, `?` and `Esc`; Run, `Ctrl+Enter`, Format by button and `Shift+Alt+F`, Copy query, the row limit, Copy result; an SQL error and its mark in the editor; Analyze by `Ctrl+Shift+Enter`; plan node selection, Estimated and Actual, the Explain button, "Explain the new query"; Profile and its link to a plan step; Raw response for run and analyze, Copy JSON; arrow keys in the tabs; "Show in plan" from the inspector and the advisor; creating an index from the inspector and analyzing again; the stale notice; hiding, showing and dragging panels; the schema sidebar's Query this, Count exactly and Reload; the Execution Plans page with a join, scan, sort and aggregation; Index Advisor's Analyze, Estimated mode and Drop; Benchmarks with a dataset mismatch fix, baseline, after, verdict, charts, both exports, the recorded environment, Start over and Cancel; Schema Explorer's selection, exact counts, reload and Query in workspace; MongoDB disconnected in the workspace and Schema Explorer; Query History's filters, search, details, Copy, Run again, Open, Refresh, Keep and Clear; Demo Lab's Analyze, Open, Benchmark and disabled MongoDB actions; every setting taking effect, surviving a reload, and Restore defaults; Overview's connections, chart, benchmarks, index changes and links.

### Bugs found by testing, and fixed

1. **Arrow keys in a tab list moved from the selected tab, not the focused one.** With focus on Results while Raw was selected, Right went to Results again.
2. **The activity chart hid requests faster than 1 ms.** Its log axis started at 1. The axis now runs between the powers of ten around the data.
3. **Overview waited for MongoDB** while the health check already said it was down. Such a database is no longer asked.
4. **The Demo Lab said an index helps for the unselective scenario.** It now reads the scenario's own before and after plans: "An index changes nothing".
5. **The plan overview covered the plan** in the workspace's narrow plan tab. It now hides below 640 px of panel width.
6. **Step names in the Profile table shrank to "Seq Scan ..."**, and History times wrapped onto two lines.
7. Grammar: "round trip of 1 runs".

### Open

- [ ] Run `npm ci`, then `npm run test:integration` with Docker. **Phase 7 is complete only when all 213 pass** (193 server, 20 dataset), as in Phase 6.
- [ ] Look at every section with MongoDB connected, especially Execution Plans for MongoDB stages and the Schema Explorer's inferred fields.
- [ ] Check the page in a Windows browser at the laptop's own resolution and scaling.
- Query history and benchmarks live in the server's memory. A restart empties them.
- React components have no unit tests. `e2e/ui_check.py` exercises them in a browser, and needs Python and Playwright.
- The layout is desktop-first. Below about 1000 px wide the workspace panels get cramped.

## Phase 6: benchmarks and before-and-after comparison (2026-12-22)

### Built

- `POST /api/benchmarks` starts a benchmark in the background: check the database and the loaded dataset, profile once, warm up, measure, fingerprint the result. `GET /api/benchmarks/:id` reports progress, `POST /api/benchmarks/:id/cancel` stops it between runs, and the server keeps the last 20
- Two kinds of time, never mixed: database-reported (PostgreSQL `EXPLAIN (ANALYZE, TIMING OFF, BUFFERS)` Execution Time, MongoDB `executionTimeMillis`) and application-observed (QLens's clock until the last row arrives). Each run records its start time, and for PostgreSQL its planning time and buffer counts
- Limits: 0 to 20 warm-up runs (3), 5 to 100 measured runs (20), 100 to 30,000 ms per run (10,000), 180 s in all, with a refusal before starting when the profiling run says the benchmark would take longer
- One lock shared with the index controls: no benchmark overlaps another benchmark or an index change
- Statistics: minimum, maximum, mean, median, sample standard deviation, coefficient of variation, and the 95th percentile by linear interpolation (Hyndman and Fan type 7)
- `POST /api/benchmarks/compare`: median before and after, difference, percentage change, speedup, a two-sided Mann-Whitney U test, plan steps removed and added, rows, documents, keys and buffers, indexes added and removed, and result equivalence from SHA-256 fingerprints. It refuses benchmarks that differ in database, kind of time, settings, dataset or database version
- Workbench: a Benchmark tab with settings, a baseline and an after step whose settings are locked to the baseline's, progress with Cancel, charts of every run, the summary statistics and the runs before and after, each with a table view, and CSV and JSON downloads
- `docs/BENCHMARKING.md`: method, formulas, worked examples and limitations

### Changed

- Added `recharts` 3.11.3 to the client. It loads only with the Benchmark tab.
- An index change now also waits for a running benchmark (409 `ACTIVITY_RUNNING`). A second index change still gets `INDEX_CHANGE_RUNNING`, as before.
- Nothing to do after updating: no new environment variables and no new seeding.

### Test environment, and what it could not cover

| Item | How it was tested |
| --- | --- |
| PostgreSQL | **Real server**, version 16.15, not the 17.12 container. The benchmark integration tests ran on the small, medium and large datasets |
| MongoDB | **Not tested against a real server.** Its benchmark code paths ran only with fake adapters in unit tests. The 2 new MongoDB benchmark integration tests **have not run**, and the 1 ms resolution of `executionTimeMillis` was taken from MongoDB's documentation, not observed |
| Statistics | Checked against NumPy and SciPy 1.18 reference values |
| Browser | Chromium: light, dark, and 390 px wide, against the real PostgreSQL, including a full before-and-after run, both downloads, the dataset mismatch and MongoDB being down |
| Windows | Not tested |

### Results

| Check | Result |
| --- | --- |
| Type check, lint, production build | Pass. The build warns that the workbench chunk, mostly Monaco, is over 500 kB, as in earlier phases |
| Unit and API tests | 506 of 506 pass (440 server, 44 client, 22 dataset) |
| Integration tests that need PostgreSQL only | 131 of 131 pass (119 server, 12 dataset) |
| Integration tests that need MongoDB | 82 written (74 server, 8 dataset). 2 are new in this phase. **None has been run on a real server** |
| Index on `(customer_id, ordered_at)`, small dataset, database time, 20 runs | Median 0.359 ms before, 0.008 ms after: difference −0.351 ms, −97.8%, 44.9×, p < 0.001. Plan: Sort and Seq Scan removed, Index Scan Backward added. Rows read 10,000 → 10. Same rows, same order |
| The same experiment twice more, in the browser | 24.7× and 27.8×. The after median sits a few steps above the 0.001 ms resolution, so the ratio moves while the difference in milliseconds barely does. BENCHMARKING.md says so |
| Application time, same query | Median 0.54 ms with one 2.75 ms outlier, coefficient of variation 73%. The median was unaffected |
| Database time compared with application time | Refused: `NOT_COMPARABLE` |
| `SELECT * FROM order_items`, application time | Refused: `RESULT_TOO_LARGE_TO_BENCHMARK` |
| Large dataset requested, small loaded | Refused: `DATASET_MISMATCH`, with a one-click fix in the page |
| Second benchmark, or an index change, during a benchmark | Refused: 409 `ACTIVITY_RUNNING` |
| Cancel | Stops after the current run. Runs kept, no statistics |
| Rewrite with `IN (42)` for `= 42` | Same rows, same order. `ORDER BY id DESC`: same rows, different order. Another customer: different |

### Bugs found by testing, and fixed

1. **A second index change got a new error code.** With the shared lock, an index change during another index change was refused as `ACTIVITY_RUNNING`, not `INDEX_CHANGE_RUNNING`. An existing test caught it. The lock now refuses index changes only for a benchmark, and the earlier check handles the rest.
2. **The after benchmark could have run the baseline's query.** The page passed the baseline's whole configuration as settings, query included. Found while reviewing the code before the first browser run. Only the settings are passed now.
3. **A test assumed a plain sequential scan.** On the large dataset PostgreSQL uses a Parallel Seq Scan. The test now accepts either.
4. **Axis units wrapped and the median label sat under a bar.** Found in screenshots. Units moved to the chart titles, and the label beside the plot.

### Open

- [ ] Run `npm run test:integration` with Docker. **Phase 6 is complete only when all 213 pass** (193 server, 20 dataset).
- [ ] Run a MongoDB before-and-after benchmark by hand, and check that `executionTimeMillis` behaves as documented.
- [ ] Check the Benchmark tab in a Windows browser.
- QLens does not measure cold-cache performance, and says so.
- Benchmarks live in the server's memory. A restart loses them.
- An index-change confirmation expires after 2 minutes, and a benchmark can take 3. Prepare the change again if it expired while waiting.

## Phase 5: index advisor (2026-12-22)

### Built

- `POST /api/databases/:engine/advise`: explains the query, actual by default, and applies fixed rules to the plan, the query's parse tree, the existing indexes and the table sizes
- 7 PostgreSQL rules: equality, range and multi-column filters, filter then sort, ORDER BY with LIMIT, join columns, and extending an index whose rows a filter mostly discards
- 5 MongoDB rules: selective COLLSCAN, unindexed filter, examined-to-returned ratio, blocking sort, and Equality, Sort, Range key order
- 16 notes that explain why no index was recommended: small tables, unselective scans, sorts without LIMIT, conditions a plain index cannot use, and indexes that already cover the keys
- Duplicate detection that knows equality keys can be in any order, sort directions can be reversed together, and partial, sparse or non-B-tree indexes do not count. Indexes a recommendation would make redundant are named
- Every recommendation has a title, engine, target, columns with their roles, evidence from plan nodes, reason, command, benefits, trade-offs, limitations and rule identifier. No speedup is claimed
- Index controls: create a recommended index and drop indexes QLens created, through prepare and apply with a single-use confirmation token. Commands are generated on the server from validated, structured requests
- Maintenance users with least privilege, separate from the query users: `qlens_maint`, a member of `qlens_shop_owner`, which now owns the shop tables, and the MongoDB role `qlensIndexMaintenance`
- A change log of every index change, failures included, in `qlens_meta.index_changes`
- Workbench: Suggest indexes button, Indexes tab with recommendation cards, "Show in plan", a confirmation dialog with the exact command, the list of indexes with the reason each one is protected, and the change log
- `docs/INDEX_ADVISOR.md`

### Changed

- **Run `npm run db:seed` once, after adding the four `*_MAINT_*` lines from `.env.example` to `.env`.** Seeding now creates the maintenance users and the change log, and gives the shop tables to `qlens_shop_owner`. Without these steps the advisor still works and the index controls stay off.
- The schema API reports each index's key columns in order, their directions, INCLUDE columns, and whether it is a B-tree, partial, valid or behind a constraint. MongoDB indexes report partial and sparse.
- Fixed in `EXECUTION_PLANS.md`: the misestimate example said that `pending` matched nothing because statuses are capitalised. They are not. Pending orders are all from the last three days, and the planner assumed the status and date conditions were independent.
- No dependency was added.

### Test environment, and what it could not cover

| Item | How it was tested |
| --- | --- |
| PostgreSQL | **Real server**, version 16.15, not the 17.12 container. The advisor tests ran on the small, medium and large datasets |
| MongoDB | **Not tested against a real server.** The rules were tested on plans constructed from MongoDB's documentation. The 14 new MongoDB integration tests, the seeding of the MongoDB maintenance user and its role, and the MongoDB index controls **have not run** |
| Browser | Chromium: light, dark, and 390 px wide, against the real PostgreSQL |
| Windows | Not tested |

### Results

| Check | Result |
| --- | --- |
| Type check, lint, production build | Pass |
| Unit and API tests | 443 of 443 pass (395 server, 26 client, 22 dataset) |
| Integration tests that need PostgreSQL only | 126 of 126 pass (114 server, 12 dataset) |
| Integration tests that need MongoDB | 80 written (72 server, 8 dataset). 14 are new in this phase. **None has been run on a real server** |
| Nine PostgreSQL scenarios, actual and estimated plans | Seven get the index the scenario documents (the covering one gets its leading key). Unselective filter and full aggregation get none |
| Create through the controls | The index has the QLens comment and owner, the plan then uses it, and the advisor recommends nothing more |
| Drop through the controls | The index is gone, and the change log shows both changes |
| Primary key, unique index, look-alike index added by hand | All refused |
| Names such as `orders; DROP TABLE x` and `id) WITH (fillfactor=10` | Refused before any command is built |
| Replayed confirmation token, request with an extra `command` field | Refused |
| The query user creates an index | PostgreSQL refuses: 42501 |
| The maintenance user reads `qlens_meta.dataset_loads` or deletes from the change log | PostgreSQL refuses: 42501 |
| A command the database rejects | Recorded in the change log as failed, with its error |

### Bugs found by testing, and fixed

1. **A join on the outer side of a nested loop was missed.** With hash joins off, PostgreSQL scanned orders in full and looked customers up by key. The join rule only looked at the inner side. It now accepts any join that reads a whole table to produce few rows.
2. **A MongoDB regular expression was read as an equality.** Extended JSON turns `{ "$regex": ... }` into a regular expression value, which looked like an exact match. It is now ignored, with a reason.
3. **Reasons read "customer_id =, and".** Conditions are now described as "customer_id (equality)".
4. **Long index names overflowed the command box on a phone.**
5. **A test assumed the change log held only its own entries.** It now looks only at entries written during the run.

### Open

- [ ] Add the `*_MAINT_*` lines to `.env`, run `npm run db:seed`, then `npm run test:integration` with Docker. **Phase 5 is complete only when all 206 pass** (186 server, 20 dataset).
- [ ] Check MongoDB 8.0 advice by hand for a few scenarios, especially the SBE plans of aggregations.
- The advisor looks at one query at a time, and does not suggest partial, expression, covering or text indexes.
- Closing the page does not stop a running query, profile or index build.
- React components have no automated tests. Their logic is tested on the server side.

## Phase 4: query profiling and execution plans (2026-12-22)

### Built

- `POST /api/databases/:engine/explain` with `estimated` and `actual` modes. PostgreSQL: `EXPLAIN (SETTINGS, FORMAT JSON)` and `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON)`. MongoDB: `explain` with `queryPlanner` and `executionStats`. Same validation, read-only transaction, time limit and concurrency slots as queries
- A plan model shared by both databases for the tree, with separate metrics for each, and the raw output kept for the plan and for every node
- PostgreSQL parser: per-loop values multiplied by loops, own time subtracted from inclusive time, parallel processes, CTEs and InitPlans, never-executed nodes, buffers, rows removed, operation names as in PostgreSQL's text output
- MongoDB parser: classic and SBE plans, aggregation pipelines with `$cursor`, `$lookup` and other stages, Extended JSON numbers, missing fields
- 18 diagnostic signals (11 PostgreSQL, 7 MongoDB), described as clues, not verdicts. A fallback plan with the raw output when a plan cannot be read
- `databaseDurationMs` is now filled in for actual plans
- Workbench: Explain button and `Ctrl+Shift+Enter`, Result and Plan tabs, Estimated and Actual switch, React Flow tree with zoom, pan, minimap, collapsible subtrees, row-scaled edges, own-time bars and signal badges, an inspector with every metric, node JSON and whole-plan JSON, and a notice when the query has changed since the plan
- 16 PostgreSQL plans captured from the real database, with the script that captures them, and 8 MongoDB plans constructed from the documented format
- `docs/EXECUTION_PLANS.md`

### Changed

- The read-only transaction moved from `query-runner.ts` to `read-only-session.ts`, so queries and plans share it. Query behaviour is unchanged, and all earlier tests still pass.
- `@xyflow/react` 13.1.0 is now installed in the client. No other dependency changed.
- ESLint allows an unused variable when it is destructured to leave out a field (`ignoreRestSiblings`).

### Test environment, and what it could not cover

| Item | How it was tested |
| --- | --- |
| PostgreSQL | **Real server**, version 16.15, not the 17.12 container. The 16 plan fixtures are its real output |
| MongoDB | **Not tested against a real server.** The parser was tested against plans constructed from MongoDB's documentation. The page was checked with those plans served in place of the API. The 27 new MongoDB integration tests **have not run** |
| Browser | Chromium: light, dark, and 390 px wide |
| Windows | Not tested |

### Results

| Check | Result |
| --- | --- |
| Type check, lint, production build | Pass |
| Unit and API tests | 316 of 316 pass (268 server, 26 client, 22 dataset) |
| Integration tests that need PostgreSQL only | 109 of 109 pass (97 server, 12 dataset) |
| Integration tests that need MongoDB | 66 written (58 server, 8 dataset). 27 are new in this phase. **None has been run on a real server** |
| All 9 PostgreSQL scenarios, explained through the API in both modes | Plan has the expected scan, and its row count matches `count(*)` of the same query |
| The same scenarios after adding their index | The expected index scan appears. For the selective filter, the selective-scan signal disappears |
| Own times of every captured plan | Add up to the root's time (CTE plans excepted, as documented) |
| Every fixture with random fields removed, 40 times each | The parsers never fail and keep the raw output |
| Error position after QLens adds `EXPLAIN` | Points at the user's text |
| `pg_sleep(10)` profiled with a 300 ms limit | Stopped, HTTP 504. Estimated, it returns at once without running |
| Plan view in Chromium | Works: select, collapse, JSON, signals, stale notice, error marks, no horizontal scrolling on a phone |

### Bugs found by testing, and fixed

1. **Parallel workers looked like repeated scans.** Below a Gather, PostgreSQL reports one loop per process, so a Parallel Seq Scan with 3 loops was reported as scanned three times. Loops there are now counted as processes.
2. **One estimation error was reported several times.** A Gather above a misestimated scan inherits its wrong row count. Nodes that only pass rows on are no longer reported when a child already is.
3. **SBE statistics came from the wrong stage.** Several low-level stages share one `planNodeId`. The node now takes the outermost stage's numbers and lists the others by name.
4. **The examined-to-returned signal appeared twice,** once for keys and once for documents. It now reports the larger, once.
5. **A large plan opened too small to read.** Fitting 9 nodes into the panel made the text unreadable. Plans now open from the root at a readable zoom, and the editor gives the plan more room.

### Open

- [ ] Run `npm run test:integration` with Docker. **Phase 4 is complete only when all 175 pass** (155 server, 20 dataset).
- [ ] Check a few plans by hand against `EXPLAIN ANALYZE` in `psql`, and against `explain` in `mongosh`, especially SBE plans from MongoDB 8.0.
- The production build reports that `react-compiler-runtime`, which React Flow uses, has a `"use no memo"` directive the bundler may not keep. It is a notice about an optimisation hint, and the page works.
- Closing the page does not stop a running query or profile.
- React components have no automated tests. The plan layout and formatting do.

## Phase 3: query execution engine (2026-12-21)

### Built

- SQL validation with PostgreSQL's own parser: one read-only statement, with clear messages for everything else
- MongoDB validation of collections, filter operators and pipeline stages at any depth, and `countDocuments`
- Limits on rows, result size, reply size, time and queries at once
- Results and errors with a query ID, timestamp, engine, row count, truncation reason and duration. The database's own time is a separate field, `null` because it is not measured yet
- `GET /api/databases/:engine/operations`
- Log lines as JSON, with secrets removed in the logger
- Workbench: execution details, "What can I run?", and messages for empty results
- `docs/QUERY_ENGINE.md`

### Changed

- `elapsedMs` in query results is now `applicationDurationMs`.
- `;` or a comment alone is now an error (`EMPTY_QUERY`). It used to return an empty result.
- `SET`, `LISTEN` and `COMMIT` are now refused with an explanation. They used to run without effect.
- An unknown filter operator is now refused by QLens (`UNSUPPORTED_OPERATION`), before MongoDB sees it.
- Seeding also stops the application role from ending its own connections. **Run `npm run db:seed` once** to apply it.

### Test environment, and what it could not cover

| Item | How it was tested |
| --- | --- |
| PostgreSQL | **Real server**, version 16.15, not the 17.12 container |
| MongoDB | **Not tested against a real server.** A stand-in spoke the wire protocol and ran the queries with a JavaScript implementation of MongoDB's query language on the real generated documents. It does not reproduce plans, permissions or error texts exactly |
| Windows | Not tested |

### Results

| Check | Result |
| --- | --- |
| Type check, lint, production build | Pass |
| Unit and API tests | 178 of 178 pass (140 server, 16 client, 22 dataset) |
| Integration tests that need PostgreSQL only | 78 of 78 pass |
| Integration tests that need MongoDB | 39 written. 9 are new or changed in this phase and **have not been run on a real server** |
| Valid SQL: WHERE, ORDER BY, GROUP BY, HAVING, JOIN, aggregates, subqueries, CTEs | Pass |
| Invalid syntax | Message, code and position are identical to PostgreSQL's own |
| Empty results, time limits, stopped and frozen databases | Pass |
| 13 unsafe statements sent past the validator, straight to the adapter | All refused by PostgreSQL itself |
| 15 ways to hide a write or JavaScript in a MongoDB command | All refused, with the place named |
| 7 queries at once with 5 slots | 5 succeed, 2 get HTTP 429, and the health check keeps working |
| Workbench in Chromium | Works. Light, dark and 390 px wide |

### Bugs found by testing, and fixed

1. **One huge value crashed the server.** `SELECT repeat('x', 600000000)` is a single row, so the row limit did not help. The driver failed to build the string outside any `try/catch`. Replies are now cut off at 32 MB.
2. **PostgreSQL restarting during a query crashed the server.** The pool listens for errors on idle connections only. The query runner now listens while it uses one.
3. **QLens never connected to MongoDB if MongoDB was down when QLens started.** In the code since Phase 1. After a failed first connection the driver's client stays closed. Earlier outage tests always began with a working connection. Each attempt now uses a new client.

### Open

- [ ] Run `npm run test:integration` with Docker. **Phase 3 is complete only when all 117 pass** (97 server, 20 dataset).
- `databaseDurationMs` is always `null` until QLens runs `EXPLAIN ANALYZE`. Done in Phase 4.
- Closing the page does not stop a running query.
- React components have no automated tests.

## Phase 2: database schemas and datasets (2026-12-21)

### Built

- PostgreSQL: 6 tables with keys, checks and foreign keys, in their own `shop` schema
- MongoDB: 3 collections with embedded and referenced data, enforced by `$jsonSchema`
- One seeded generator for both, in three sizes: 10,000, 100,000 and 500,000 orders
- `db:seed`, `db:reset` and `db:inspect`, the last with integrity checks and fingerprints
- 9 performance scenarios for each database, also offered as examples in the workbench
- Schema API: primary keys, foreign keys with delete rules, and separate estimated and exact counts
- `qlens_meta` for QLens's own data, out of reach of dataset resets and of workbench queries
- `docs/DATABASE_DESIGN.md`

### Changed

- **`db:reset` now removes only the demo dataset.** It used to delete the Docker volumes, which would have deleted query history. That command is now `db:destroy`.
- Seeding removes the four tables of the first sample dataset from the `public` schema.
- Integration test files run one at a time, because the scenario tests briefly add an index.

### Test environment, and what it could not cover

| Item | How it was tested |
| --- | --- |
| PostgreSQL | **Real server**, version 16.15, all three sizes. Not the 17.12 container |
| MongoDB | **Not tested against a real server.** A protocol stub received a full `large` load and confirmed the number of documents, batches, stored types and commands. Validators, integrity checks, fingerprints and plans were not run |
| Windows | Not tested |

### Results

| Check | Result |
| --- | --- |
| Type check, lint, production build | Pass |
| Unit and API tests | 98 of 98 pass (60 server, 16 client, 22 dataset) |
| Integration tests that need PostgreSQL only | 53 of 53 pass |
| Integration tests that need MongoDB | 31 written. **27 have never been run on a real server.** The other 4 are from Phase 1 |
| Seed reproducibility, PostgreSQL | Equal fingerprints after seeding twice, different with another seed |
| Seed reproducibility, generator | The small dataset matches its recorded SHA-256 hash |
| Dataset counts | Small, medium and large all have exactly the expected orders, customers and products |
| Referential integrity, small and large | All 6 checks pass, 0 violations |
| Document structure | All 12,500 documents of the small dataset match the validators, checked in JavaScript |
| PostgreSQL scenarios | 9 of 9 plans change as described, at all three sizes |
| Reset | Query history survives. Indexes added by hand are removed |
| Failed load | Rolled back, the previous dataset is unchanged |
| Load time, PostgreSQL | Small 0.3 s, medium 2 s, large 9 s |
| Adding keys after the rows instead of before | Large: 9 s instead of 21 s, same fingerprint |
| Workbench in Chromium | Scenarios, exact counts, reseeding and reset while the server runs |

### Open

- [x] Dataset tests, confirmed by the project owner on Windows with Docker Desktop on 2026-12-21: 20 of 20 integration tests pass (12 PostgreSQL, 8 MongoDB), as do all 98 unit and API tests. Both databases give the same order counts per status, equal to the ones generated on Linux.
- [ ] Server tests on the same setup, run by the project owner: 63 of 64 pass, including all 18 scenarios and the comparison of both databases. The one failure was a mistake in the test, now fixed (see below). **Phase 2 is complete when all 182 tests pass.** `npm run test:integration` in the project root runs both suites, and each prints its own total: 64, then 20.
- Fixed: the MongoDB date test filtered on `createdAt`, a field that orders had only in the first sample dataset. In the current one it is `orderedAt`. The test now checks the five orders on each side of a date, the format of the returned dates, and that plain text does not match a date. It was confirmed to fail when `$date` parsing, date output or the filter is broken on purpose.
- Nothing records query history yet. The table exists and is protected.
- MongoDB loads in steps, not in one transaction, because a standalone server has none. After a failed load, seed again.

## Query workbench, built ahead of Phase 2 (2026-12-21)

### Built

- A first sample dataset, since replaced by the one in Phase 2
- Schema API and explorer: columns, keys, indexes, sizes and row estimates for PostgreSQL, and sampled fields for MongoDB
- Query API: read-only, one statement, with a row limit and a time limit
- Workbench page: Monaco editor, examples, results, and a mark at the position of a syntax error
- The status page moved to **Connections** with its behaviour unchanged

All Phase 1 tests were kept. Only the way two test files create the app changed, because the app now takes more services.

### Test environment, and what it could not cover

Built in the same Linux workspace as Phase 1, without Docker images or a MongoDB server.

| Item | How it was tested |
| --- | --- |
| PostgreSQL | **Real server**, version 16.15 with the full sample data, not the 17.12 container |
| MongoDB | **Not tested against a real server.** A throwaway protocol stub confirmed the commands sent, the limits, cursor clean-up and error mapping. Seeding MongoDB was not run |
| Windows | Not tested |

### Results

| Check | Result |
| --- | --- |
| Type check, lint, production build | Pass |
| Unit and API tests | 78 of 78 pass (57 server, 16 client, 5 seed) |
| PostgreSQL integration tests | 28 of 28 pass, including the 5 from Phase 1 |
| MongoDB integration tests | 12 written, 4 from Phase 1. **The 8 new ones have not been run** |
| Same revenue from both databases | 1 written, **not run** |
| 11 attempts to get past read-only access | All rejected, and the data was unchanged |
| PostgreSQL frozen during a query | Request ends 1 second after its limit, the next query works |
| 40 queries at once with a pool of 10 | All succeed, never more than 10 connections |
| Workbench in Chromium with all external requests blocked | Works. Light, dark and 390 px wide |

### Bugs found by testing, and fixed

1. **`COPY orders TO STDOUT` crashed the whole server.** COPY uses protocol messages that `pg-cursor` has no handler for, so the driver threw outside any `try/catch`. A read-only role is allowed to run it, so permissions did not help. The cursor now handles those messages and rejects the statement.
2. **`Ctrl+Enter` right after a paste ran the previous query.** The shortcut used React's copy of the text, which was one render behind. It now reads the editor.
3. **Error marks would have been misplaced after leading blank lines.** The server trimmed the query before running it, and PostgreSQL counts positions from the start of what it receives. The text is no longer trimmed.

### Open

- The MongoDB parts are still to be confirmed on a real server. See the open item of Phase 2.
- React components have no automated tests. They were checked in a browser.
- A running query cannot be cancelled from the page. It ends at its time limit of 10 seconds.

## Phase 1: foundation (2026-12-21)

### Built

- npm workspace with `client` and `server`, exact dependency versions and one shared `.env`
- Docker Compose for PostgreSQL 17.12 and MongoDB 8.0.40: named volumes, health checks, ports on 127.0.0.1
- Init scripts that create a restricted application user in each database
- PostgreSQL and MongoDB adapters with connection pools, time limits and error classification
- Health endpoints, central error handling, request IDs and graceful shutdown
- Status page that checks every 5 seconds

### Test environment, and what it could not cover

Built in a Linux workspace that could not download Docker images or a MongoDB server. So:

| Item | How it was tested |
| --- | --- |
| PostgreSQL | **Real server**, version 16.15 installed natively, not the 17.12 container |
| MongoDB | **Not tested against a real server.** The connected path ran against a throwaway stub that speaks the wire protocol with SCRAM login. Failure paths used the real driver and real sockets |
| Compose file | Parsed and validated. **Containers were never started** |
| Windows | Not tested. The tools and scripts used are cross-platform |

### Results

| Check | Result |
| --- | --- |
| Type check, lint, production build | Pass |
| Unit and API tests | 34 of 34 pass (24 server, 10 client) |
| PostgreSQL integration tests | 5 of 5 pass, real server |
| MongoDB integration tests | 4 of 4 pass, **stub only** |
| PostgreSQL init script, run with the image's `psql` flags | Creates a role with no administrative rights |
| `pg_isready` check during simulated first-time setup | Correctly reports not ready |
| Database stopped, then started, while the server runs | Reports 503, then recovers without a restart |
| PostgreSQL process frozen | `ETIMEDOUT` after 3 seconds, then recovers |
| SIGTERM on the compiled server | Exit code 0, no connections left in `pg_stat_activity` |
| Invalid configuration, port in use | Clear message, exit code 1 |
| Status page in Chromium | Correct when all is up, one database is down and the server is down. Light, dark and 375 px wide |

### Bugs found by testing, and fixed

1. **PostgreSQL connection timeouts were reported as `UNKNOWN`.** The driver wraps a vague inner error inside the useful timeout error, and the classifier read the inner one first. It now uses the inner error only when it recognises it.
2. **Shutdown stalled on keep-alive connections.** `server.close()` drops connections that are idle at that moment. One that was busy became idle afterwards and stayed open for seconds. Idle connections are now swept until the server has closed.
3. **The production bundle contained React's development build.** Vite's `loadEnv` applied `NODE_ENV=development` from the shared `.env`. The server never used that variable, so it was removed. The bundle went from 434 kB to 224 kB.

### Open

- [x] Containers and the MongoDB adapter, confirmed by the project owner on Windows with Docker Desktop on 2026-12-21: PostgreSQL 17.12 and MongoDB 8.0.40 healthy, 9 of 9 integration tests pass, and outage and recovery work for both.
- A stopped MongoDB takes about 3 seconds to be reported, because the driver keeps retrying until its server selection timeout. PostgreSQL reports a refusal at once.
- React components have no automated tests. Their logic is tested through `utils/format.ts` and `api/health.ts`, and the page was checked in a browser.
- Request logs are plain text and are not saved to a file.
