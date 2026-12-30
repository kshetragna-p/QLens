# Demo Lab and interview demo

The Demo Lab turns QLens's features into six reproducible experiments. Each one measures a real query, proposes one index, creates it only after you confirm, measures again and shows what actually changed. Nothing is simulated, and no result is promised in advance: if an experiment does not improve, the page shows the real numbers and lists possible reasons.

Open it from the sidebar (**Demo Lab**, `Alt+9`). It has three views:

| View | For |
| --- | --- |
| Experiments | Working through the six experiments in any order |
| Interview demo | One experiment in about five minutes, with a timer and talking points |
| Scenario library | All 18 prepared queries of the dataset, to analyze, open or benchmark freely |

## Before you start

| Check | How |
| --- | --- |
| Both databases run, with a dataset | `npm run db:up`, then `npm run db:seed` (small) |
| The index controls are on | `.env` has the `*_MAINT_*` lines and you have run `npm run db:seed` since adding them |
| Results are kept | `.env` has the `POSTGRES_META_*` lines. Without them, the experiments still work, but results are lost when the server restarts |
| The experiment starts clean | Its Reset step is greyed out, or use it |

The interview view shows the same checklist before the timer starts.

## What every experiment contains

| Step | What happens | Where the numbers come from |
| --- | --- | --- |
| 1. The problem | A problem statement, the relevant schema, the initial query, and why it should be slow | Written in `client/src/utils/lab.ts` |
| 2. Baseline | **Measure the baseline** runs a benchmark: one profiling run (its plan is shown), 3 warm-ups, 20 measured runs | The database, through the benchmark API |
| 3. Suggested optimization | The index, why it should help, and **Create the index** | The server prepares the exact command; nothing runs until you press **Create index** in the confirmation dialog |
| 4. Optimized | **Measure with the index**, with the same settings | As step 2 |
| 5. Measured comparison | Medians before and after, speed-up, percentage change, Mann-Whitney U p-value, plan steps removed and added, whether both returned the same rows, and the expected versus the actual plan | The comparison API |
| Concept | The DBMS idea behind the result | Written in `lab.ts` |
| Reset | Drops the index (with confirmation) and deletes the experiment's stored benchmarks | Index controls and `DELETE /api/benchmarks?tag=` |

**Show the live plan** opens the query in the workspace and analyzes it, so the plan tree is on screen. That adds an entry to Query History.

The benchmarks are tagged `lab:<experiment>:<size>:before` and `:after` and stored in `qlens_meta.benchmark_results`. The page reads its progress from the server every time it opens: a reload, a second tab or a server restart shows the same state. Each benchmark is also in Query History, as an entry of kind Benchmark.

PostgreSQL experiments measure **database time** (`EXPLAIN (ANALYZE, TIMING OFF)` Execution Time). MongoDB experiments measure **application time**, the round trip, because MongoDB reports database time in whole milliseconds, too coarse for the small dataset. [BENCHMARKING.md](BENCHMARKING.md) explains both.

## The six experiments

The measurements below are from the development environment of Phase 8: PostgreSQL 16.15 on Linux, warm caches, nothing else running. They show what the page displays; **your numbers will differ**, and the page always shows your own. MongoDB was not available in that environment, so its experiments have no example numbers yet.

### 1. Sequential scan versus index scan (PostgreSQL)

```sql
SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42;
```

Without an index on `customer_id`, the plan is a **Seq Scan on orders** that reads all 10,000 rows to return 30. The index `qlens_orders_customer_id_idx` on `orders (customer_id)` turns it into a **Bitmap Index Scan** followed by a Bitmap Heap Scan. Measured on small: median 0.44 ms before, 0.030 ms after; rows read by table scans fell from 10,000 to 30; p < 0.001; the same 30 rows.

### 2. Join optimization (PostgreSQL)

```sql
SELECT o.id, o.ordered_at, i.quantity
FROM products p
JOIN order_items i ON i.product_id = p.id
JOIN orders o ON o.id = i.order_id
WHERE p.id = 321;
```

The primary key of `order_items` is `(order_id, product_id)`, which cannot find items by product. The plan reads all of `order_items`. With `qlens_order_items_product_id_idx` the join becomes nested loops with index lookups on both sides. Measured on small: 0.73 ms before, 0.059 ms after.

### 3. Sorting with and without an index (PostgreSQL)

```sql
SELECT id, customer_id, total_cents FROM orders ORDER BY total_cents DESC LIMIT 20;
```

Without an index the plan reads every order into a top-N **Sort**. An ascending index on `total_cents` is read backwards (**Index Scan Backward**) and stops after 20 rows: no sort, no full read. Measured on small: 1.3 ms before, 0.014 ms after.

### 4. Collection scan versus index scan (MongoDB)

`{ "find": "orders", "filter": { "customerId": 42 }, "projection": { "items": 0, "payments": 0 } }`

Expected: **COLLSCAN** before, **IXSCAN** on `qlens_customerId_1` and FETCH after, with documents examined falling to the number returned. Not yet run against a real MongoDB.

### 5. Compound index: equality, then sort (MongoDB)

`{ "find": "orders", "filter": { "customerId": 1 }, "sort": { "orderedAt": -1 }, "limit": 10, ... }`

Expected: COLLSCAN and an in-memory **SORT** before; an IXSCAN on `qlens_customerId_1_orderedAt_1`, read backwards, with no SORT stage after. The concept section explains the equality, sort, range rule and why the field order matters. Not yet run against a real MongoDB.

### 6. The same query at different dataset sizes (PostgreSQL)

The query of experiment 1, measured without and with the index at each dataset size. Measure the loaded size, press **Reset the experiment** (which only drops the index here and keeps the results), load the next size and repeat:

```powershell
npm run db:seed medium
npm run db:seed large
npm run db:seed          # back to small
```

The results table and chart (both axes linear) collect every size. Measured: without the index 0.48, 4.9 and 35 ms for 10,000, 100,000 and 500,000 orders, roughly in proportion to the table; with it 0.029, 0.067 and 0.13 ms, nearly flat. At the large size PostgreSQL runs the scan in parallel (Gather and Parallel Seq Scan); the lab counts that as the same sequential scan. **Delete the results of every size** clears the table.

## Reading the outcome

The comparison box says which of these happened:

| Outcome | Meaning |
| --- | --- |
| The plan changed as expected, and the query got measurably faster | A step uses the index, the steps expected to go are gone, and the Mann-Whitney test calls the difference faster |
| The plan uses the index, but the measurements do not show a clear speed-up | Often a small table that already fits in memory, or a difference within the noise |
| The plan uses the index, but a step expected to disappear is still there | The index helped one part of the work only |
| The database did not use the index | The planner judged another plan cheaper. That can be right |

Whenever it is not the first, the page lists possible reasons for that database. The verdict is never assumed: it is computed from the optimized plan and the comparison.

If the **baseline** plan does not show the scan the experiment expects, another index is probably serving the query already, for example one created in Index Advisor. The page says so; drop that index for a clean baseline.

## Interview demo: five minutes

Choose **Interview demo**, pick an experiment (experiment 1 is the safest), check the list, and press **Start the timer**. The script highlights the step to work on and scrolls to it. **Next** and **Back** move through it; the times are targets, and the script says when you are more than 15 seconds behind.

| Time | Stage | On screen | Say |
| --- | --- | --- | --- |
| 0:00 | Set the scene | Problem, schema, query | QLens runs real queries on a seeded dataset; the problem; the hypothesis |
| 0:45 | Measure the baseline | Measure the baseline | Warm-ups, 20 runs, median and p95; the plan shows the full scan; database time excludes the network |
| 1:30 | Diagnose and propose | The scan in the plan, the suggested index | It reads far more than it returns; why this index; indexes cost writes and storage |
| 2:15 | Create the index safely | Create the index, read the command, confirm | Prepare and confirm with a one-time token; a separate maintenance user that may only touch `qlens_` indexes |
| 2:45 | Measure again | Measure with the index | Same settings, so the index is the only difference; what you expect, then what happened |
| 3:45 | Compare honestly | The comparison | Medians, speed-up, p-value; the same rows; if no improvement, the reasons |
| 4:30 | Reset and limits | Reset the experiment | Reproducible for the next person; one machine, warm caches, synthetic data; what you would do next |

Tips:

- Run the experiment once before the interview, then reset it. The first measurement after starting the databases can be slower.
- If time is short, skip **Show the live plan**; the profiling plan is already in the baseline step.
- If the result is not an improvement, say so and use the listed reasons. Showing that you trust measurements over expectations is the point.
- Leaving the Demo Lab for another section keeps the timer running; the Demo Lab stays mounted.

### Questions an interviewer may ask

**Why not always add the index?** Every index is updated on each insert, update and delete of the indexed columns, takes storage and memory, and gives the planner more to consider. Add one for a measured reason.

**Why is the speed-up so large here and small elsewhere?** A lookup that returns 30 rows of 10,000 avoids 99.7% of the reading. A filter that matches most rows gains nothing, and PostgreSQL rightly keeps the full scan (the scenario library's "Unselective filter" shows it).

**Why the median, and why a statistical test?** Run times are skewed by caches and scheduling; the median resists outliers. The Mann-Whitney U test asks whether the two sets of runs differ by more than chance, without assuming a normal distribution.

**How do you know the optimization did not change the answer?** Both benchmarks fingerprint their result with SHA-256, in order and sorted; the comparison reports whether the rows are identical.

**Is this cold-cache performance?** No. Warm-ups fill the caches on purpose; measuring cold caches needs restarting the database and dropping the operating system's page cache. [BENCHMARKING.md](BENCHMARKING.md) covers the limits.

**Could the demo damage the data?** The query user is read-only. Index changes use a separate maintenance user that can create and drop only indexes named `qlens_`, after a confirmation that expires in two minutes. QLens's own records use a third user that can write only `qlens_meta`.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Create the index is disabled | Measure the baseline first; or the index controls are off (the step says why) |
| Measure the baseline is disabled, saying the index exists | Drop it from the step, or Reset |
| A benchmark fails with `DATASET_MISMATCH` | The dataset changed while the page was open. Reload the page |
| The loaded dataset is "not one of the standard sizes" | Load one with `npm run db:seed`, `medium` or `large` |
| `409 ACTIVITY_RUNNING` | Another benchmark or index change is running, perhaps from another tab. Wait for it |
| Results vanish after a server restart | The metadata user is not configured; see "Before you start" |
