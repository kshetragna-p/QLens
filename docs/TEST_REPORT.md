# Test report

The pre-interview audit and the final verification, both of 2026-12-23: what was checked, how, the results, and what still needs your machine. Every result below comes from a command that was actually run. Anything that could not run here says so and gives the command to run yourself.

## Fixes after the laptop run (2026-12-23)

Your laptop run with real containers: 324 server integration tests passed, 4 failed. Causes and fixes:

| Failure | Root cause | Fix |
| --- | --- | --- |
| `advisor` MongoDB rare-value: 0 recommendations | The MongoDB integration tests ran against your working database. The evidence points to a `qlens_status_1` index left there from manual benchmarking: the advisor rightly said "already indexed", and a later file saw only `_id_` on `orders` because failure 2's cleanup had dropped it. Whatever was there, a test must not depend on it | MongoDB tests now run in `qlens_integration_test`, seeded by the global setup. A new first test checks both test databases start with no QLens index |
| `advisor` external index protection: `qlens_status_1` accepted | Consistent with the same leftover: the test's `createIndex` is a no-op on an identical index, and the log said QLens created it, so the drop was allowed (then the test's cleanup dropped it). The investigation also found a real gap: an index that disappears without QLens (`npm run db:seed` drops every index) leaves a stale "create" in the log, which would vouch for an index of the same name created later by someone else | Isolation as above. Ownership now also needs the index's key columns to equal those logged at creation, and an index the log claims but that no longer exists is recorded as removed: by `db:seed` and `db:reset`, and whenever the server lists indexes or prepares a drop |
| `mongodb-query`: index shape | Phase 5 added `partial` and `sparse` to every index in the schema API (the client types and the advisor use them); this assertion was written before and had never run against MongoDB | Assertion updated to the current contract |
| `security`: 6,151 ms for 1,000 rows | The query, `generate_series` in `FROM`, makes PostgreSQL write all 50 million rows to a temporary file (85,450 pages, about 670 MB) before the first row. QLens added nothing: 2.0 s inside PostgreSQL, 2.0 s through the API; on Docker Desktop's virtual disk, 6 s. The test measured the disk, not QLens | Two streaming queries (50 million and 100 million rows) now measure QLens's early stop, with a tighter 2 s limit (actual: 26 and 66 ms). A separate test checks a materialized result is still bounded |

New regression tests: 5 unit (stale and replaced ownership), 2 PostgreSQL and 2 MongoDB integration (an index lost and recreated outside QLens, an index replaced with other keys), 2 dataset integration (reload records), 1 isolation check, and the split large-result tests.

Run here: typecheck, lint, 610 unit tests (488 server, 96 client, 26 dataset), builds, and the PostgreSQL integration tests: 257 server and 14 dataset pass; the working database's history, change log, benchmarks and indexes were identical before and after. **Not run here:** every MongoDB test, including the new ones and the MongoDB test-database setup.

## Final verification (packaged project)

Run on a fresh unzip of `QLens.zip` in an empty folder, unless noted.

| Check | Command | Result |
| --- | --- | --- |
| Create `.env` | `node scripts/setup.mjs` (first step of `npm run setup`) | Created `.env` from `.env.example`; a second run leaves it alone |
| Install | `npm ci` | 413 packages from the lockfile |
| Type checking, linting | `npm run typecheck`, `npm run lint` | Pass, 0 problems |
| Unit and API tests | `npm test` | **605 of 605 pass**: 483 server, 96 client, 26 dataset |
| Builds | `npm run build` | Pass (Monaco chunk size warning only) |
| Compose file | `docker compose config --quiet` | Pass |
| Integration, PostgreSQL | `npm run test:integration` | **265 of 265 pass** (252 server, 13 dataset). The 84 that need MongoDB fail or skip with `ECONNREFUSED 127.0.0.1:27018`; all checked to be connection errors |
| Start and stop | `npm start`, then `Ctrl+C` | Page 200, API reachable through the Vite proxy, foreign `Host` 403; `Ctrl+C` shut both down cleanly ("Shutdown complete") |
| Health | `npm run check:health` | PostgreSQL up; MongoDB reported down with `ECONNREFUSED` |
| Dataset inspection | `npm run db:inspect postgres` | 6 integrity checks pass; only essential indexes |
| Reset with the server stopped | `npm run lab:reset` | Explains that the server is not running; exit code 1 |
| **Demo workflow, 12 steps** | `python e2e/demo_workflow.py` against `qlens_e2e` (same code, from the working folder) | **19 of 19 pass**: open, schema without the index, 30 rows, Seq Scan plan, signal "Read 10,000 rows to keep 30", recommendation `orders (customer_id)`, baseline, confirmation showing `CREATE INDEX "qlens_orders_customer_id_idx" ON "shop"."orders"` with nothing created before confirming, index created, new plan uses it, after benchmark, verdict 10.8× as fast (median 0.280 → 0.026 ms, p < 0.001, same rows), history with run, analysis and benchmarks, `lab:reset` dropped the index and kept the history |
| Browser check, every action | `python e2e/ui_check.py` against `qlens_e2e` | **127 of 127 pass** |
| Demo workflow on MongoDB | — | **Not run: no MongoDB here.** See "Pending verification" |
| `npm run setup`, `db:up`, `stop`, `db:restart` | — | **Not run: no Docker daemon here.** They call `docker compose up -d --wait`, `down` and `restart` |

## Environment of this run

| Item | Here | Your laptop |
| --- | --- | --- |
| Operating system | Linux, 2 CPU cores | Windows, HP laptop |
| Node.js | 22 | 22.14 |
| PostgreSQL | **16.15, installed natively** on port 5433, with `pg_stat_statements` loaded | 17.12 in Docker |
| MongoDB | **Not available.** Installing it was refused in this environment | 8.0.40 in Docker |
| Docker | Compose CLI v5.8.1 only. No daemon, so containers could not start | Docker Desktop |
| Browser | Chromium (Playwright) at 1440 by 900, 1280 by 720 and 1100 by 700 | Your own |

## How to run every check

```powershell
npm ci
npm run setup                     # .env, databases, small dataset
npm run typecheck                 # TypeScript: client, server, scripts, database definitions
npm run lint                      # ESLint, including unawaited promises and React hook rules
npm test                          # unit and API tests, no database needed
npm run build                     # client production build and server compile (server/dist)
docker compose config --quiet     # validates docker-compose.yml
npm run test:integration          # real databases (see "Test isolation")
```

Optional browser check, in its own database (PowerShell):

```powershell
$env:POSTGRES_DB='qlens_e2e'; npm run db:seed small postgres   # creates and seeds qlens_e2e
$env:POSTGRES_DB='qlens_e2e'; npm run dev                      # leave running
python e2e/ui_check.py                                         # another terminal; needs Python 3.10+ and Playwright
python e2e/demo_workflow.py                                    # the 12-step demonstration workflow
```

`e2e/ui_check.py` was written for MongoDB **down**, to test the disconnected paths. With MongoDB running, the checks named "MongoDB down" fail by design.

## Test isolation

| Suite | Database it changes | How |
| --- | --- | --- |
| Server integration, PostgreSQL | `qlens_integration_test` only | A Vitest global setup creates it, seeds the small dataset (seed 42) with the same code as `npm run db:seed`, and drops it when the run ends. `POSTGRES_DB` is overridden for the test workers only |
| Server integration, MongoDB | `qlens_integration_test` and `qlens_integration_test_meta` only | The same global setup seeds them (small, seed 42), creates a test copy of the app user there (MongoDB users sign in against one database), and afterwards drops both databases, that user, and the test database's privileges from the shared roles. `MONGO_DB` is overridden for the test workers only |
| Dataset integration | `qlens_dataset_test` (both databases), created and dropped by the tests | Unchanged |
| Browser check | `qlens_e2e` | Refuses to run against any other database unless given `--allow-working-database` |
| Demo workflow | `qlens_e2e` | Refuses to run against any other database |

**Checked here:** with a canary index `qlens_canary_idx` added to the working database, the full server integration suite ran twice. Afterwards the working database had the same history count (5), benchmark count (47), change-log count (120), load timestamp and canary index as before, and `qlens_integration_test` was gone. Before this audit, two test files dropped **every** `qlens_` index in the working database when they finished, including ones you created.

## Results

| Check | Command | Result |
| --- | --- | --- |
| Type checking | `npm run typecheck` | Pass |
| Linting | `npm run lint` | Pass, 0 problems |
| Unit and API tests | `npm test` | **605 of 605 pass**: 483 server, 96 client, 26 dataset |
| Client production build | `npm run build` | Pass. Warns that the Monaco chunk is over 500 kB, as in every phase |
| Server build | `npm run build` | Pass. The compiled `server/dist/index.js` started, served requests, survived an outage and shut down cleanly |
| Compose file | `docker compose config --quiet` | Pass. Both ports published on 127.0.0.1 only; PostgreSQL starts with `pg_stat_statements` |
| Integration, PostgreSQL only | `npm run test:integration` | **265 of 265 pass**: 252 server (127 of them the new security suite), 13 dataset |
| Integration, needs MongoDB | same | **Not run.** 84 tests (76 server, 8 dataset) fail or skip with `ECONNREFUSED 127.0.0.1:27018`. Every one of the 74 server failures was checked: all are MongoDB connection errors |
| Skipped by design | same | 2 server tests (scenarios where no index applies) |
| Browser check, every visible action | `python e2e/ui_check.py` against `qlens_e2e` | **127 of 127 pass**, in two consecutive runs on a restarted server |
| Browser check refuses the working database | same, server on `qlens` | Refused, with instructions, and changed nothing |
| Layout audit, 10 sections at 3 sizes | Playwright script (below) | No page overflows the window. No console errors |
| Keyboard audit, 60 Tab stops per section | Playwright script (below) | Every focusable element shows a focus ring, after two fixes |
| PostgreSQL outage | Stop PostgreSQL with `-m immediate` under the compiled server | Queries and history answer 503, Monitoring reports the failure, nothing crashes, everything recovers once PostgreSQL is back, `SIGTERM` shuts down in 1 ms |

**Expected on your laptop with both databases:** `npm run test:integration` passes 335 server tests (2 skipped by design) and 23 dataset tests, **358 in all** (after the fixes of 2026-12-23 below).

## What the audit verified

### Backend

| Area | Verified behaviour | Evidence |
| --- | --- | --- |
| PostgreSQL pooling | Pool of 10 per role, 5 user queries at once, then 429; idle and in-use connection errors are handled | Unit tests; earlier "7 queries with 5 slots" test; outage test |
| MongoDB lifecycle | A new client when the first connection fails, so QLens can start before MongoDB | Unit tests. **Not run against MongoDB here** |
| Database permissions | The query user cannot write, create indexes, or read `qlens_meta`, `pg_authid` or server files; the metadata user cannot read the shop; the maintenance user cannot read QLens's data | Security suite, dataset grant test |
| Read-only enforcement | 37 kinds of write, DDL, privilege change, server file access and session tampering refused on the query endpoint; the first 16 on explain, the first 8 on advise | Security suite, against the real database |
| SQL validation | PostgreSQL's own parser; one statement; writes found under `EXPLAIN` and in CTEs; `SELECT INTO`, `FOR UPDATE` and null characters refused | Security suite and unit tests |
| MongoDB validation | 25 attacks (`$where`, `$function`, `$accumulator`, `$out`, `$merge` at any depth, write commands, system collections, cross-database `$lookup`, admin stages, Extended JSON code) refused **before reaching the adapter**, plus nesting 200 levels deep | Security suite, with an adapter that fails the test if called |
| Timeouts | `pg_sleep(10)` with a 300 ms limit: 504 in under 3 s | Security suite |
| Bounded results | 50 million streamed rows and a 100-million-row cross join: 1,000 returned, `truncated`, in 26 ms and 66 ms (limit 2 s); a result PostgreSQL materializes first is still bounded; option limits enforced; request bodies over 100 kB get 413 | Security suite |
| Benchmark limits | Runs, warm-ups, dataset and tag validated; a write is refused with 422 before a benchmark starts | Security suite |
| Index management | Injected table and column names, schema-qualified and catalog tables, expressions, extra `command` fields, unknown actions, primary keys, unique constraints and indexes QLens did not create are all refused; tokens are single-use and spent by any use, including one on the wrong engine; the generated command is exactly `CREATE INDEX "qlens_..." ON "shop"."orders" USING btree ("...")` | Security suite |
| Error handling | No credential appears in any error body; driver messages stay in the server log | Security suite |
| Graceful shutdown | Server, monitoring timer, query, maintenance and metadata pools all closed on `SIGTERM` | Compiled server run |
| Credential protection | `.env` is excluded from the ZIP; the logger removes secrets; configuration errors name the variable, never its value | Unit tests, ZIP listing |
| Localhost only | Server binds 127.0.0.1 and refuses any other `SERVER_HOST`; Host headers other than localhost get 403; Compose publishes on 127.0.0.1 | Unit tests, security suite, `docker compose config` |

### Database correctness

| Area | Evidence |
| --- | --- |
| Primary and foreign keys, checks | Dataset integration tests: 6 integrity checks, 0 violations; essential indexes only |
| Seed reproducibility | Same fingerprints after seeding twice, different with another seed; the generator's SHA-256 matches its recorded value |
| Reset | Removes the demo data only; QLens's data survives a reset and a reseed |
| Index creation and removal | Through the controls on the real database, in the advisor, benchmark and security suites; the after-state is checked by snapshot |
| Query results | Integration tests compare results with `count(*)` and known rows |
| Plan parsing | 16 captured PostgreSQL plans and 8 MongoDB plans in unit tests; own times add up; fuzzed fields never break the parser |
| Index recommendations | Advisor unit tests and the nine-scenario integration test |
| Benchmark calculations | Statistics against NumPy, the Mann-Whitney U test against SciPy 1.18 |
| History persistence | Real `qlens_meta` round trips: entries, stored plans, search treating `%` as text, cascade delete, saved-query uniqueness |
| Monitoring accuracy | New: three queries raise the table's sequential-scan counter by at least 3; database and table sizes match `pg_database_size` and `pg_total_relation_size` |

### Frontend

The browser check clicks every navigation item, button, dialog, editor action, table, chart and Demo Lab step (127 checks). Two extra scripts ran for this audit, kept out of the repository because they only report:

- **Layout**: for each of the 10 sections at 1440 by 900, 1280 by 720 and 1100 by 700, the document's scroll size and every element wider than its parent. Only false alarms remained: Recharts' own zero-width measuring wrapper, and buttons that are revealed on hover.
- **Keyboard**: 60 presses of Tab in each section, recording each focused element without a visible focus style.

## Issues found and fixed

| # | Severity | Issue | Fix |
| --- | --- | --- | --- |
| 1 | High | Seeding any other MongoDB database (the dataset tests do) **replaced** the privileges of the shared `qlensIndexMaintenance` and `qlensMonitoring` roles with that database's, so after `npm run test:integration` the index controls and monitoring would have stopped working on `qlens` | Roles now keep the privileges of other databases. 4 new unit tests |
| 2 | High | Granting the monitoring role looked for the app user in the seeded database, so seeding a test database would have failed with "user not found" | The user is found in whichever database holds it |
| 3 | High | Two integration files dropped every `qlens_` index in your working database, and integration tests wrote to its `qlens_meta` | PostgreSQL integration tests run in `qlens_integration_test` |
| 4 | High | The browser check cleared your history and dropped your indexes | It runs only against `qlens_e2e`; `npm run db:seed` creates that database |
| 5 | Medium | DNS rebinding: a website could point its domain at 127.0.0.1 and use the API | Requests for any other host name get 403 |
| 6 | Medium | Another website could cancel a running benchmark with a bodiless cross-site POST | Every POST must be JSON (415 otherwise) |
| 7 | Medium | `SERVER_HOST` accepted any address, so QLens, which has no sign-in, could be exposed on the network | Only loopback addresses are accepted |
| 8 | Medium | A connection lost during a history write could end the server process, and the broken connection went back to the pool | The transaction listens for the error and discards the connection |
| 9 | Low | Query, explain and advise accepted unknown fields | Their bodies are strict |
| 10 | Low | A benchmark of a write was accepted with 202 and failed in the background, leaving a failed record | Refused at once with 422 |
| 11 | Low | Every page re-rendered on each 5-second health check, the kept-mounted workspace included | Health moved to its own contexts; only the status bar, Overview and Settings follow every check, the rest only a change of connection status. Measured: 0 workspace renders in 16 idle seconds |
| 12 | Low | Overview said benchmarks are "kept in the server's memory until it restarts", untrue since Phase 8 | Card renamed "Recent benchmarks" |
| 13 | Low | Monitoring's note credited all idle activity to sampling, while health checks and pages add their own | Note names all three |
| 14 | Low | Focused charts and panel resize handles showed no visible focus | Focus rings added |

## Known limitations

- **MongoDB has not run against a real server in any phase.** Its code paths are covered by unit tests with fakes and by validation tests that need no MongoDB.
- PostgreSQL here is 16.15, natively installed; your containers run 17.12.
- No containers were started here: `docker compose config` validated the file, not the images.
- Windows was not tested.
- React components have no unit tests; the browser check exercises them.
- Monitoring samples only while its page is open. The application user sees only its own statements in `pg_stat_statements`.
- Benchmarks measure warm caches only, as [BENCHMARKING.md](BENCHMARKING.md) explains.

## Pending verification on your laptop

- [ ] `npm ci`, then `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`: all pass, 605 unit tests.
- [ ] `docker compose config --quiet` prints nothing.
- [ ] `npm run db:up` and `npm run db:seed`, then `npm run test:integration`: **358 pass** (335 server, 23 dataset), 2 skipped by design.
- [ ] After that run, Index Advisor still offers index controls and Monitoring shows MongoDB server statistics (checks fix 1).
- [ ] Optional: the browser check against `qlens_e2e` with MongoDB stopped (`docker compose stop mongodb`): 127 pass.
- [ ] Demo Lab experiments 4 and 5, which use MongoDB.
- [ ] `npm run setup` on a fresh copy: creates `.env`, starts both containers and seeds both databases.
- [ ] `npm stop`, `npm run db:up`, `npm run db:restart`: containers stop and start; the data is kept.
- [ ] **MongoDB demo workflow, by hand:** select MongoDB in the header; in the workspace run `{ "find": "orders", "filter": { "customerId": 1 }, "sort": { "orderedAt": -1 }, "limit": 10 }`; Analyze shows `COLLSCAN` and a blocking `SORT`; the recommendation is a compound index on `customerId`, then `orderedAt`; benchmark, create it after confirmation, Analyze shows `IXSCAN` with no `SORT`, benchmark again, compare; History lists both; `npm run lab:reset` reports `mongodb: dropped qlens_customerId_...` for it. Demo Lab experiments 4 and 5 run the same steps with their expected plans.
