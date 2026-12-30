# Benchmarking

QLens can measure a query many times, change one thing, measure it again the same way, and say whether the change made a difference. This document explains how, which formulas it uses, and what the numbers cannot tell you.

The code is in `server/src/benchmark/` (statistics, comparison, result fingerprints), `server/src/services/benchmark.service.ts` (the run protocol) and `client/src/components/benchmark/` (the Benchmarks section).

## What a benchmark answers

> "On this computer, with this dataset loaded and the cache warm, how long does this query take, and did my change make it faster?"

It does **not** answer:

- how long the query takes on another computer, or on a server under real traffic
- how long it takes the first time, from a cold cache (see [Caching](#caching-and-warm-up))
- whether PostgreSQL is faster than MongoDB. The two databases store the data differently, the queries differ, and so does what each reports as its time. QLens never compares a PostgreSQL benchmark with a MongoDB one: the comparison API refuses.

## The before-and-after workflow

The Benchmarks section follows these steps, on the query in the Query Workspace:

| Step | What happens | Where |
| --- | --- | --- |
| 1. Profile the original query | One `EXPLAIN ANALYZE` or `executionStats` run, which also validates the query | Run baseline |
| 2. Capture its plan | The plan of that run, the work it did, and the indexes on the tables it reads | Run baseline |
| 3. Baseline measurements | Warm-up runs, then measured runs, one at a time | Run baseline |
| 4. Change one thing | Create an index through the index controls, or rewrite the query in the editor | Index Advisor or the workspace editor |
| 5. Capture the new plan | As in steps 1 and 2 | Run after |
| 6. Same benchmark again | The after benchmark reuses the baseline's settings: they are locked | Run after |
| 7. Compare | Medians, difference, change, speedup, significance, plan steps, work done, indexes, result equivalence | Shown at once |

The API behind it:

| Method and path | Purpose |
| --- | --- |
| `POST /api/benchmarks` | Start a benchmark. Returns 202 and the benchmark, running. Refuses with 409 `ACTIVITY_RUNNING` while another benchmark or an index change runs |
| `GET /api/benchmarks/:id` | Progress, then the result. The client polls every 400 ms |
| `POST /api/benchmarks/:id/cancel` | Stop after the current run. The runs so far are kept, without statistics |
| `GET /api/benchmarks?tag=&limit=` | Stored and running benchmarks, newest first (50 by default, at most 200). `tag` matches exactly, or every tag it begins when it ends in `:` |
| `DELETE /api/benchmarks?tag=` | Deletes the stored benchmarks with that tag or tag prefix. Returns `{ deleted }` |
| `GET /api/benchmarks/dataset/:engine` | The dataset loaded now, from the number of orders: `{ size, orders }` |
| `POST /api/benchmarks/compare` | `{ beforeId, afterId }`. Returns the comparison, or 400 `NOT_COMPARABLE` |
| `GET /api/benchmarks/limits` | The limits below |

Since Phase 8 each finished benchmark is stored in `qlens_meta.benchmark_results` (when the metadata user is configured), without its raw plan output, and recorded in the query history as one entry: its median, in its own kind of time. The runs inside a benchmark are not recorded one by one. A benchmark can carry a `tag` (lower-case letters, digits, `:`, `_` and `-`, up to 100 characters), which the Demo Lab uses to find an experiment's before and after again. Without the metadata user, benchmarks live in memory, as before. CSV and JSON downloads still work either way.

| Error | When |
| --- | --- |
| `VALIDATION_ERROR` (400) | A setting outside its range, an unknown field, or an ID that is not a UUID |
| `NOT_COMPARABLE` (400) | The two benchmarks differ in a setting that must match. The message lists each one |
| `BENCHMARK_NOT_FOUND` (404) | Unknown, deleted, or (without the metadata user) no longer among the last 20 |
| `ACTIVITY_RUNNING` (409) | Another benchmark or an index change is running |

A benchmark that starts but cannot finish is returned with `status: "failed"` and one of these codes in `error`: `DATASET_MISMATCH`, `BENCHMARK_TOO_LONG`, `BENCHMARK_TIME_LIMIT`, `RESULT_TOO_LARGE_TO_BENCHMARK`, `DATABASE_UNAVAILABLE`, `NO_DATABASE_TIME`, or any query error from [QUERY_ENGINE.md](QUERY_ENGINE.md), since the query is validated as usual.

## Two kinds of time, never mixed

Each benchmark measures one kind of time, chosen before it starts. Its runs, statistics and exports all say which. The comparison API refuses to compare a benchmark of one kind with one of the other.

| | Database-reported time | Application-observed time |
| --- | --- | --- |
| PostgreSQL | `Execution Time` from `EXPLAIN (ANALYZE, TIMING OFF, BUFFERS, FORMAT JSON)`. Planning time is recorded separately for each run, and not included | QLens's clock (`performance.now()`) from sending the query until the last row has arrived, read through a cursor |
| MongoDB | `executionTimeMillis` from `explain` with `executionStats`. MongoDB documents it as the time for plan selection and execution | QLens's clock from sending the command until the last document has arrived |
| Resolution | 0.001 ms for PostgreSQL. **1 ms for MongoDB**, which reports whole milliseconds | Below 0.001 ms. QLens rounds nothing |
| Includes | The executor's work inside the database | The database's work, the network round trips, the driver decoding the rows, QLens converting MongoDB documents to Extended JSON, and the event loop |
| Leaves out | Sending rows to the client. Parsing. The network | Taking a connection from the pool and starting the read-only session |
| Best for | Did an index or rewrite change the work the database does? | What would an application notice? |

Application time must read the whole result, so it is refused for a result over 10,000 rows (`RESULT_TOO_LARGE_TO_BENCHMARK`). Add a `LIMIT` or measure database time.

## The run protocol

1. **Check the environment.** The database must be up. Its version is recorded. The dataset is detected from the exact number of orders (10,000 small, 100,000 medium, 500,000 large) and must be the one the user chose, or the benchmark stops with 409 `DATASET_MISMATCH`. QLens never loads a dataset: that is `npm run db:seed`.
2. **Profile once.** The query runs once with `EXPLAIN ANALYZE` or `executionStats`. This validates it as Explain does, records the plan, the rows or documents examined, the buffer counts and the indexes on every table the plan reads. If that run's time multiplied by the number of runs exceeds 180 seconds, the benchmark stops before it starts (`BENCHMARK_TOO_LONG`).
3. **Warm-up runs.** Run and recorded, but not counted.
4. **Measured runs.** Strictly one after another: the next starts only after the previous has finished. Each has its own time limit.
5. **Statistics** over the measured runs.
6. **Result fingerprint.** The query runs once more and its rows are hashed, so a rewrite can be checked later (see [Result equivalence](#result-equivalence)).

Nothing else runs in QLens meanwhile. One lock covers benchmarks and index changes: both share the computer's CPU and disk, and an index created mid-benchmark would change the plan half way through. A second benchmark, or an index change, is refused with 409 until the first finishes.

| Limit | Default | Range |
| --- | --- | --- |
| Warm-up runs | 3 | 0 to 20 |
| Measured runs | 20 | 5 to 100 |
| Time limit per run | 10,000 ms | 100 to 30,000 ms |
| Whole benchmark | | 180 s, then 504 `BENCHMARK_TIME_LIMIT` |
| Rows read, application time and fingerprint | | 10,000 |
| Benchmarks kept in memory while running or without the metadata user | | 20 |

## Statistics

All statistics are over the **measured** runs only. With durations sorted as $x_{(1)} \le \dots \le x_{(n)}$:

| Statistic | Formula | Note |
| --- | --- | --- |
| Minimum, maximum | $x_{(1)}$, $x_{(n)}$ | |
| Mean | $\bar{x} = \frac{1}{n}\sum x_i$ | Pulled up by a few slow runs |
| Median | $x_{((n+1)/2)}$ for odd $n$; the mean of the two middle values for even $n$ | The headline number, because it ignores a few outliers |
| Standard deviation | $s = \sqrt{\frac{1}{n-1}\sum (x_i - \bar{x})^2}$ | Sample standard deviation (Bessel's correction). None for a single run |
| Coefficient of variation | $s / \bar{x}$ | How much runs vary relative to their size. None when the mean is 0 |
| 95th percentile | See below | |

### Percentiles

QLens uses linear interpolation between closest ranks, **Hyndman and Fan type 7**. It is the default of NumPy (`numpy.percentile`), R (`quantile`, type 7) and Excel's `PERCENTILE.INC`, so the CSV export reproduces it in any of them.

With 0-based sorted values $x_0 \le \dots \le x_{n-1}$ and $p = 0.95$:

$$h = (n - 1)\,p, \qquad Q(p) = x_{\lfloor h \rfloor} + (h - \lfloor h \rfloor)\,(x_{\lfloor h \rfloor + 1} - x_{\lfloor h \rfloor})$$

Worked example, from the unit tests: the values 0.4, 2.2, 3.1, 3.3, 6.6, 7.7, 8.8, 9.9, 10.1, 12.5 and 15.2 give $h = 10 \times 0.95 = 9.5$, so $Q = 12.5 + 0.5 \times (15.2 - 12.5) = 13.85$. NumPy gives the same.

With 20 runs, $h = 18.05$: the 95th percentile is almost exactly the second slowest run. It is a description of these runs, not a reliable estimate of the true tail. More runs make it steadier.

### Zero durations

MongoDB reports whole milliseconds, so a fast query often reports 0 ms. QLens keeps every 0: dropping them would bias every statistic upwards. Where a formula would divide by zero it returns nothing, with a note, rather than infinity:

- median before is 0 ms: no percentage change
- median after is 0 ms: no speedup ratio
- both are 0 ms: the verdict is "below resolution"
- mean is 0 ms: no coefficient of variation

## Comparing before and after

| Value | Formula | Reading |
| --- | --- | --- |
| Difference | $\tilde{a} - \tilde{b}$ | Negative is faster. $\tilde{b}$ and $\tilde{a}$ are the medians before and after |
| Change | $\frac{\tilde{a} - \tilde{b}}{\tilde{b}} \times 100\%$ | −50% means half the time. It cannot go below −100% |
| Speedup | $\tilde{b} / \tilde{a}$ | 2× means twice as fast, 0.5× twice as slow |

For example, a median of 0.359 ms before and 0.008 ms after gives a difference of −0.351 ms, a change of −97.8% and a speedup of 44.9×. Change and speedup are two views of one ratio: speedup $= 1 / (1 + \text{change}/100)$.

When a median is within 10 steps of the resolution (below 0.01 ms in PostgreSQL, below 10 ms in MongoDB), a one-step jitter moves the ratio a lot, and the comparison says so. In the example above, two more runs of the same experiment gave 24.7× and 27.8×: the after median moved between 0.008 and 0.014 ms. The difference in milliseconds is the stabler number.

### Is the difference real?

Two medians always differ a little. QLens tests whether the measured runs before and after could plausibly come from the same distribution, with a **two-sided Mann-Whitney U test**. It compares ranks, not values, so it needs no assumption that times are normally distributed (they rarely are: they have a floor and a long tail).

1. Rank all $n = n_1 + n_2$ runs together. Tied values share the mean of their ranks.
2. $U = R_1 - \frac{n_1(n_1+1)}{2}$, where $R_1$ is the rank sum of the before runs.
3. Under the null hypothesis, $\mu_U = \frac{n_1 n_2}{2}$ and, with the tie correction, $\sigma_U^2 = \frac{n_1 n_2}{12}\left(n + 1 - \frac{\sum_t (t^3 - t)}{n(n-1)}\right)$, where $t$ is the size of each group of ties.
4. With the continuity correction, $z = \frac{\max(|U - \mu_U| - 0.5,\ 0)}{\sigma_U}$ and $p = 2\,(1 - \Phi(z))$.

This is the normal approximation, the same as SciPy's `mannwhitneyu(method="asymptotic", use_continuity=True)`. The unit tests check four cases against SciPy, including ties and runs of 0 ms. Below 8 runs on either side the approximation is rough, and the comparison says so. QLens allows no fewer than 5.

| Verdict | When |
| --- | --- |
| Faster | $p < 0.05$ and the after median is lower |
| Slower | $p < 0.05$ and the after median is higher |
| No clear difference | $p \ge 0.05$, or equal medians |
| Below resolution | Both medians are 0 |

A p-value below 0.05 means the runs differ more than chance would usually produce *in this session*. It says nothing about other computers, and runs taken one after another are not fully independent (see [Variability](#measurement-variability)).

### Comparable or not

`POST /api/benchmarks/compare` refuses (400 `NOT_COMPARABLE`) unless both benchmarks finished and have the same database, kind of time, warm-up runs, measured runs, time limit per run, dataset (by exact order count) and database version. The query may differ: that is a rewrite.

### What else changed

- **Plan steps.** Each plan node becomes "operation using index on relation", and the two lists are compared as multisets: removed, added and unchanged. For example, "Sort" and "Seq Scan on orders" removed, "Index Scan Backward using qlens_orders_customer_id_ordered_at_idx on orders" added.
- **Work done**, from the profiling run: rows read by PostgreSQL scans (kept plus removed by filters), MongoDB documents and keys examined, and PostgreSQL shared buffer hits (8 kB pages found in memory) and reads (pages requested from the operating system, which may still have them cached).
- **Indexes** on the tables the plan reads, added or removed between the two benchmarks.

### Result equivalence

A faster query that returns different data is not an optimization. Each benchmark ends by reading its result once more (up to 10,000 rows) and hashing it with SHA-256, twice: in the order returned, and sorted. Each PostgreSQL row is hashed as the text values PostgreSQL sends. Each MongoDB document is serialized with its keys sorted, so `{a, b}` and `{b, a}` match.

| Status | Meaning |
| --- | --- |
| Same rows, same order | Columns, row count and ordered hash match |
| Same rows, different order | Only the sorted hash matches. Fine unless the order matters |
| Different results | Columns, count or rows differ. The comparison's headline says the timing shows no optimization |
| Not verified | A result had more than 10,000 rows, or could not be read |

Hashes catch any difference, but equal hashes only show equal results **for this dataset**. Two queries that agree here can disagree on other data: equivalence in general is a proof about the queries, which QLens does not attempt. A query with `ORDER BY ... LIMIT` on a column with ties can legitimately return different rows under another plan.

## Limitations

### Caching and warm-up

PostgreSQL keeps recently used pages in shared buffers, and the operating system keeps file pages in its own cache. MongoDB's WiredTiger cache does the same. The profiling run, the warm-up runs and every measured run read the same pages, so **every measured run reads a warm cache**. Warm-up runs exist to reach that state before measuring: the first runs of a session are often slower (the W1 bar in the chart shows it).

**QLens does not measure cold-cache performance.** That would need restarting the database and dropping the operating system's page cache before each run, which needs administrator rights on the database host. QLens does not do it and does not claim to. Buffer *reads* in PostgreSQL are not proof of disk access, since the operating system may serve them from memory.

### Hardware and environment

Results hold for one computer at one moment. CPU model and frequency scaling, power plan, memory, disk, Docker Desktop's virtual machine on Windows, and the database version all change the numbers. The recorded environment (database version, dataset, indexes, settings, timestamps) is there to make that explicit. Re-run both sides on the same computer rather than comparing with someone else's numbers.

### Concurrent workloads

QLens prevents its own benchmarks and index changes from overlapping, and Monitoring stops sampling while a benchmark runs. It cannot see other work: another application using the database, a browser, a virus scan, autovacuum or MongoDB's background tasks. Close what you can, and treat outliers as a sign of interference. The median resists a few of them.

### Instrumentation overhead

Measuring changes what is measured:

- `EXPLAIN ANALYZE` counts rows at every plan node. `TIMING OFF` removes the per-node clock calls, which are the larger cost, but the counting remains.
- `EXPLAIN ANALYZE` executes the query and discards its rows, so database time does not include converting and sending them. A query returning many wide rows costs more in a real application than its database time suggests.
- MongoDB's `explain` builds a full statistics document for each run.
- Application time includes Node.js's event loop and the driver, which add tens of microseconds of their own variation.

### Measurement variability

Runs of the same query vary: caches, CPU scheduling, garbage collection in Node.js and timers all add noise. The coefficient of variation shows how much. In development here, database time for one PostgreSQL lookup varied by 5 to 7% between runs. Application time for the same query varied by 73%, from a single 2.75 ms run among runs near 0.5 ms. Small differences, a few percent, are within that noise and the significance test will usually say so.

Runs taken one after another are not independent samples: a background task can slow several in a row. The Mann-Whitney test assumes independence, so its p-value is a guide, not a guarantee. The line chart of measured runs shows drift, if any.

## Charts and exports

The Benchmarks section draws every run in order (warm-ups in grey, not counted, with a dashed median line), the five summary statistics before and after, and the measured runs before and after. Each chart has a "Show as a table" view with every value, and a tooltip on hover.

The two series colours (blue `#257de0` and orange `#f47230` on the light field, `#338ced` and `#e76624` on the dark field `#0d1524`) were checked with a colour-vision-deficiency validator: the worst simulated difference between them is ΔE 26.6, far above the target of 8. Orange is below 3:1 contrast on white, so values are always available as text: the median is labelled and every chart has its table view.

| Export | Contents |
| --- | --- |
| CSV, one row per run | `label, benchmark_id, engine, measurement, dataset, orders, database_version, phase, run, duration_ms, planning_ms, shared_hit, shared_read, started_at`. Warm-ups are included and marked, so every statistic can be recomputed. RFC 4180 quoting, CRLF line ends. Text that a spreadsheet would run as a formula is prefixed with `'` |
| JSON, everything recorded | Both benchmarks with their settings, environment, runs, plans, statistics and fingerprints, the comparison, and the methods used |

## Tests

| What | Where | How checked |
| --- | --- | --- |
| Mean, median, standard deviation, percentiles, coefficient of variation | `server/tests/unit/benchmark-statistics.test.ts` | Against NumPy |
| Mann-Whitney U and p-value, with ties and zeros | Same file | Against SciPy 1.18 |
| Improvement, regression, no difference, division by zero, notes | `server/tests/unit/benchmark-comparison.test.ts` | Hand-computed values |
| Comparability, plan diff, index diff, equivalence, key order | Same file | |
| Run protocol: warm-ups excluded, kinds of time, too large, wrong dataset, too long, cancel, lock, API validation | `server/tests/unit/benchmark-service.test.ts` | Fake adapters |
| A real index improvement, rewrite equivalence, kinds of time, refusals, the lock | `server/tests/integration/benchmark.integration.test.ts` | Real PostgreSQL, all three dataset sizes. The MongoDB cases need a real MongoDB |
| Formatting, CSV and JSON exports | `client/tests/benchmark-*.test.ts` | |
