# Implementation report

Final state of QLens, 2026-12-23. Every result below was produced by a command that was actually run; [TEST_REPORT.md](TEST_REPORT.md) has the full list and the exact commands.

## Completed features

| Area | What exists |
| --- | --- |
| Datasets | One seeded generator fills PostgreSQL (6 normalized tables) and MongoDB (3 collections, items and payments embedded) with the same shop: 10,000, 100,000 or 500,000 orders. Seed, reset and inspect commands; 6 integrity checks; useful indexes missing on purpose |
| Schema | Tables, columns, keys, indexes and sizes; inferred MongoDB fields; estimated or exact counts |
| Query engine | One read-only SQL statement (validated by PostgreSQL's parser) or MongoDB `find`, `countDocuments`, `aggregate` (allow-lists). Read-only role and transaction, timeouts, row, size and concurrency limits |
| Execution plans | Estimated and measured plans from both databases, parsed into one model, own times, 18 diagnostic signals, interactive tree |
| Index advisor | 7 PostgreSQL and 4 MongoDB rules, 16 kinds of explanatory note, ESR key order, duplicate detection |
| Index controls | Generated commands, two-step confirmation with single-use tokens, separate maintenance users, change log, three-layer drop protection |
| Benchmarks | Warm-up and measured runs, database or application time, percentiles, Mann-Whitney U, plan differences, result fingerprints, CSV and JSON |
| History | Every run, explain, analysis and benchmark in PostgreSQL; stored plans; search, filters, pages; saved queries |
| Monitoring | PostgreSQL and MongoDB statistics, gauges and counters apart, rates between samples, `pg_stat_statements` |
| Demo Lab | Six experiments with confirmation, measurement, comparison and reset; five-minute interview mode |
| Frontend | Ten sections, dark theme, keyboard shortcuts, resizable panels, per-database status |
| Security | Localhost only, Host check, JSON-only POSTs, strict schemas, least-privilege users, no secrets in errors or logs |
| Packaging | Pinned dependencies and lockfile, `.env.example`, `.gitignore`, VS Code extension list, one-command setup, start, stop, restart, seed, reset, test and build |
| Documentation | README, Learning guide, Interview guide (45 questions), architecture, database design, query engine, plans, advisor, benchmarking, demo guide, test report, build log |

## Test results

| Check | Result |
| --- | --- |
| Type checking and lint | Pass |
| Unit and API tests | 605 of 605 |
| Integration, PostgreSQL | 265 of 265 (127 of them security tests against the real API) |
| Integration, MongoDB | 84 not run: no MongoDB server in the build environment |
| Production builds | Pass |
| `docker compose config` | Pass |
| Browser check, every action | 127 of 127 |
| 12-step demo workflow, PostgreSQL | 19 of 19 checks; index made the query 10.8× faster (0.280 → 0.026 ms median, p < 0.001, same rows) |
| Start, health, `Ctrl+C` from a fresh unzip | Pass |

## Setup

```powershell
npm ci
npm run setup     # .env, both databases in Docker, small dataset
npm start         # http://127.0.0.1:5173
```

Stop with `Ctrl+C`, then `npm stop` for the databases. The README lists every other command.

## Known limitations

- Single user, localhost only, no authentication.
- MongoDB features are covered by unit tests but have not run against a real MongoDB server.
- Benchmarks are warm-cache, single machine.
- The advisor considers one query at a time and suggests B-tree indexes only.
- No query cancellation from the page; no React component tests; desktop layout.

## Remaining blockers

These need your machine; the build environment had no Docker daemon and no MongoDB.

1. **MongoDB.** Run `npm run test:integration` with both containers up (expected 358 pass, 2 skipped by design) and the MongoDB demo workflow by hand (steps in TEST_REPORT.md).
2. **Docker commands.** `npm run setup`, `npm stop`, `npm run db:up` and `npm run db:restart` were not executed here.
3. **Windows.** Developed and verified on Linux; the commands avoid shell-specific syntax, but PowerShell itself was not tested here.
4. **PostgreSQL 17.** Verified on 16.15; your containers run 17.12, which passed every earlier phase on your laptop.
