# Execution plans

A database turns a query into a **plan**: a tree of small steps, such as "read this table", "look up these keys in that index", "join these two inputs", "sort". This guide explains how to read the plans that PostgreSQL and MongoDB report, and how QLens shows them.

Every PostgreSQL number in this guide comes from a plan that PostgreSQL 16 really produced on the demo dataset. The plans are kept in `server/tests/fixtures/plans/postgres`, each with its query and settings. The MongoDB examples show the documented format and are marked as such: no MongoDB server was available while this was written.

## Estimated and actual plans

| | Estimated | Actual |
| --- | --- | --- |
| PostgreSQL | `EXPLAIN (SETTINGS, FORMAT JSON)` | `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON)` |
| MongoDB | `explain` with `queryPlanner` | `explain` with `executionStats` |
| Runs the query? | No | **Yes, completely** |
| Shows | The chosen plan, and the planner's guesses: costs and row counts | The same plan, plus what each step really did: time, rows, loops, buffers |

An estimated plan is free and safe for any query. An actual plan runs the query, so it takes as long as the query does. QLens runs it with the same protection as any other query: only `SELECT` for PostgreSQL, inside a `READ ONLY` transaction with a time limit, and only validated read-only commands for MongoDB.

QLens adds `EXPLAIN` itself. Type the query alone. If PostgreSQL rejects it, the error position refers to your text, not to the longer text that QLens sent.

## Reading a PostgreSQL plan

### The tree

Data flows **upwards**. The leaves read tables. Each step passes its rows to its parent, and the root returns the result. PostgreSQL prints the root first, and so does QLens, at the top.

`hash-join-aggregate` sums sales per top-level category over four tables:

```
Sort                                    8 rows
└ GroupAggregate                        8 rows
  └ Sort                           23,344 rows
    └ Hash Join  (c.parent_id = parent.id)
      ├ Hash Join  (p.category_id = c.id)
      │ ├ Hash Join  (i.product_id = p.id)
      │ │ ├ Seq Scan on order_items i   23,344 rows
      │ │ └ Hash
      │ │   └ Seq Scan on products p       500 rows
      │ └ Hash
      │   └ Seq Scan on categories c        40 rows
      └ Hash
        └ Seq Scan on categories parent     40 rows
```

### Costs are not milliseconds

Every node has a **startup cost** and a **total cost**, in the planner's own unit. By default, reading one 8 kB page in order costs 1.0 and processing one row costs 0.01. Costs are for comparing plans with each other. They are not a time, and a cost of 2564 does not mean 2.5 seconds. That plan actually ran in 29.5 ms.

- **Startup cost** is the work before the first row can be returned. A Sort has a high startup cost, because it must read all its input first. A Seq Scan starts at 0.
- **Total cost** is the work to return all rows. It **includes the children**, so the root's total cost is the cost of the whole plan.

QLens labels costs as cost units and never converts them to time.

### Cardinality estimates

Each node also has an estimated number of **rows** and their average **width** in bytes. The planner derives them from statistics that `ANALYZE` collects: the number of rows, the most common values, a histogram and the number of distinct values per column.

The planner picks join methods, join order and scan types based on these numbers, so a wrong estimate can lead to a bad plan. In `misestimate` (500,000 orders), the query asks for pending orders placed before June 2025:

```
Gather                     estimated 1,393 rows   actual 0
└ Parallel Seq Scan orders estimated   580 rows per process   actual 0
```

Pending orders exist, and so do orders before June 2025, but no order is both: the generator only leaves orders of the last three days pending. The planner keeps statistics for each column separately and assumes the two conditions are independent, so it multiplied their selectivities. Correlated columns are a classic cause of bad estimates. `CREATE STATISTICS` can teach the planner about some of them. A 580-fold overestimate costs little here, but the same mistake on the outer side of a join can make PostgreSQL choose a hash join where a few index lookups would do, or the other way round.

### Actual time and rows are per loop

With `ANALYZE`, each node reports `Actual Startup Time`, `Actual Total Time`, `Actual Rows` and `Actual Loops`. **Times and rows are averages for one loop.** A node runs more than once when it is the inner side of a nested loop or part of a correlated subquery.

`subplan-repeated` counts each customer's orders in a correlated subquery, for 50 customers:

```
Seq Scan on orders o   loops 50   rows 38 per loop   0.297 ms per loop
                       Rows Removed by Filter: 9,962 per loop
```

The totals are 50 × 38 = **1,900 rows**, 50 × 0.297 = **14.85 ms** and 50 × 9,962 = **498,100 rows discarded**. The scan alone read the orders table 50 times. Reading only the per-loop numbers would make it look 50 times cheaper than it was. QLens multiplies by the loops and shows both values.

### Parent times include their children

A node's time **includes the time of everything below it**. The root's time is close to the time of the whole query. In `hash-join-aggregate`, the Hash Join on order_items took 5.884 ms, of which 1.458 ms was the Seq Scan below it and 0.143 ms the Hash. Its **own** time is 5.884 − 1.458 − 0.143 = 4.283 ms.

Adding up the times of all 13 nodes gives 115.6 ms, four times the 29.5 ms that the query took, because each child is counted again in every node above it. **QLens never adds inclusive times.** It works out each node's own time (its inclusive time over all loops minus that of its direct children) and checks in its tests that, in every captured plan with exact timing, the own times add up to the root's time, not more. The share bar on each node is its own time divided by the execution time.

Three cases need care, and QLens marks their times as approximate:

- **Parallel plans.** Below a `Gather` or `Gather Merge`, the loops are processes running at the same time: the leader and each launched worker. In `parallel-aggregate`, the Parallel Seq Scan reports 3 loops of 13.1 ms each. They overlapped, so the scan took about 13.1 ms of wall time, not 39.4 ms. QLens treats loops there as processes (`Workers Launched` + 1) and does not multiply.
- **CTEs and InitPlans.** A materialized CTE runs once, as a child of the node that uses it, and a `CTE Scan` reads its stored rows. The CTE's time can appear both under its own node and in the scans that pull rows from it. QLens does not subtract a CTE's time from its parent twice, and marks CTE Scan times as approximate.
- **Steps that stop early.** Under a `Limit`, or on the inner side of a semi or anti join, a node stops as soon as its parent has enough rows. In `sort-top-n`, the Sort was estimated at 10,000 rows and reported 20, because LIMIT stopped asking. That is not an estimation error, and QLens does not report one.

A node with **0 loops never ran**. In `never-executed`, no order has id −1, so the nested loop never needed to look up a customer. QLens shows such nodes dimmed, with "Never executed".

### Buffers

`BUFFERS` reports how many 8 kB blocks each node touched, **including its children**, like times.

| Field | Meaning |
| --- | --- |
| Shared hit | Found in PostgreSQL's own cache (`shared_buffers`) |
| Shared read | Not in that cache. It came from the operating system's cache or from disk, which QLens cannot tell apart |
| Shared dirtied, written | Changed by this query, or written out to make room. Rare for a `SELECT` |
| Temp read, written | Temporary files, used when a sort or hash did not fit in `work_mem` |

`index-scan` read 2 blocks that were not cached. Run the same query again and they are usually hits, and faster. Compare repeated runs before drawing conclusions.

### Scan types

| Node | How it reads | Typical choice when |
| --- | --- | --- |
| Seq Scan | Every page of the table, in order. Tests each row against the filter | Most rows match, the table is small, or no index fits |
| Parallel Seq Scan | The same, with the pages shared among several processes | The table is large. `Gather` collects the processes' rows |
| Index Scan | Walks the index, then fetches each matching row from the table | Few rows match, or the order of the index is needed |
| Index Only Scan | Reads only the index, when it contains every column the query needs | The index covers the query. `Heap Fetches` counts rows it still had to check in the table |
| Bitmap Index Scan + Bitmap Heap Scan | First collects matching row positions from the index, then reads the table pages in physical order, each page once | More rows than suit an Index Scan, too few for a Seq Scan. Can combine several indexes |
| CTE Scan, Subquery Scan, Function Scan | Read rows produced elsewhere in the plan | `WITH`, subqueries in `FROM`, set-returning functions |

`seq-scan-selective` looks for the 30 orders of one customer with no index on `customer_id`: a Seq Scan reads all 10,000 orders and discards 9,970. With an index (`index-scan`), a Bitmap Index Scan finds the 30 positions and a Bitmap Heap Scan reads only the pages that hold them. Execution time fell from 0.513 ms to 0.175 ms. On this small table, the scan is still fast. The difference grows with the table.

### Join algorithms

| Join | How it works | Cost grows with | Good when |
| --- | --- | --- | --- |
| Nested Loop | For each outer row, search the inner side | Outer rows × the cost of one inner search | The outer side is small and the inner side has an index on the join key |
| Hash Join | Build a hash table from one side (the `Hash` node), then look up each row of the other side | The size of both inputs, read once each | Larger inputs, an equality condition, and a hash table that fits in `work_mem` |
| Merge Join | Read both inputs sorted on the join key and step through them together | Both inputs, plus sorting if they are not already in order | Both inputs are already sorted, for instance by an index |

`nested-loop-index` finds the orders that contain one product. The outer side returns 23 order items, so the inner Index Scan on `orders_pkey` runs **23 loops**, each a fast key lookup. A nested loop is cheap here and expensive with 23,000 outer rows. `hash-join-aggregate` joins all 23,344 order items, so PostgreSQL builds small hash tables of products and categories and passes the order items through them once.

A `Hash` node holds the hash table. When it does not fit in `work_mem`, PostgreSQL splits it into **batches** and writes the rest to temporary files. `hash-batches` ran with `work_mem` lowered to 64 kB: `Hash Batches: 2`, and 23 temporary blocks written.

`Memoize` caches the inner results of a nested loop by key, and `Materialize` stores an inner input so that it can be read again. Both trade memory for repeated work.

### Sorts and aggregates

| Sort Method | Meaning |
| --- | --- |
| quicksort | In memory |
| top-N heapsort | Under a `LIMIT`: keeps only the best N rows in memory |
| external merge | Did not fit in `work_mem`. Sorted runs were written to temporary files and merged |

`sort-disk` sorts 10,000 orders with `work_mem` at 64 kB: `external merge`, `Disk`, 55 temporary blocks written. With the default 4 MB the same sort uses quicksort in memory.

`HashAggregate` groups rows in a hash table. `GroupAggregate` needs its input sorted by the group key, which is why `hash-join-aggregate` has a Sort below it. In a parallel plan, each process computes a `Partial` aggregate and a `Finalize` aggregate above the Gather combines them.

### Subplans

`InitPlan` runs once, before the node it belongs to, and passes on a value. `SubPlan` runs for each row that needs it, so its loops can be large. QLens shows both as children of the node that uses them, connected by a dashed line, with their role ("SubPlan 1") on the node.

## Reading a MongoDB plan

### Query planner and execution statistics

MongoDB considers the indexes that could serve a query, runs each candidate plan briefly, and keeps the one that returns results fastest. The `queryPlanner` section shows the **winning plan** and the **rejected plans**. With `executionStats`, MongoDB also runs the winning plan to the end and reports what each stage did.

There are no cost units. MongoDB does not estimate rows. It compares candidate plans by trying them, and caches the winner for queries of the same shape.

### Stages

As in PostgreSQL, data flows up from the leaves, and each stage has an `inputStage`, or several `inputStages`.

| Stage | Meaning |
| --- | --- |
| COLLSCAN | Reads every document in the collection. The equivalent of a Seq Scan |
| IXSCAN | Walks a range of an index (`indexName`, `keyPattern`, `indexBounds`) |
| FETCH | Loads the documents for the index entries below it, and applies any remaining filter |
| SORT | Sorts in memory. **Blocking**: it must collect every input document before it returns the first |
| PROJECTION_DEFAULT, _SIMPLE, _COVERED | Shapes the output. `_COVERED` means the index alone answered the query, with no FETCH |
| LIMIT, SKIP | Limit and skip |
| OR, SORT_MERGE | Combine several index scans for an `$or` |
| SUBPLAN | Plans each branch of an `$or` separately |
| COUNT_SCAN | Counts index entries without fetching documents |
| EOF | The collection does not exist, so there is nothing to read |

An aggregation reports its pipeline as a `stages` array. Its first entry, `$cursor`, holds the query layer: the stages that read documents, with any `$match`, `$sort` or `$project` that MongoDB moved into it. The other entries are the remaining aggregation stages, such as `$group` or `$lookup`. QLens draws the pipeline stages above the query layer that feeds them. When MongoDB can run the whole pipeline in the query layer, there is no `stages` array.

### Statistics

| Field | Meaning |
| --- | --- |
| nReturned | Documents or entries the stage passed up |
| keysExamined | Index entries read |
| docsExamined | Documents read |
| executionTimeMillisEstimate | Time in **whole milliseconds**, including the stages below |
| works, advanced, needTime | How often the stage was asked for work, how often it returned something, and how often it needed more input first |

The ideal is `keysExamined` ≈ `docsExamined` ≈ `nReturned`: every entry read was needed. Many more examined than returned means MongoDB read entries only to throw them away. A typical case is an index on one filtered field, when the query also filters on others.

### Two execution engines

MongoDB 8.0 has two engines, and they report differently.

- **Classic** (`explainVersion` "1"): `winningPlan` and `executionStages` are trees of the stages above, each with its statistics.
- **Slot-based, SBE** (`explainVersion` "2"): `winningPlan.queryPlan` is a readable tree like the classic one, and `slotBasedPlan` describes the low-level program. In `executionStats`, the stages are low-level ones (`scan`, `filter`, `project`, `group`), each tagged with the `planNodeId` of the queryPlan node it implements.

QLens draws the queryPlan tree in both cases. For SBE, it gives each node the statistics of the outermost low-level stage with its `planNodeId`, and lists the other low-level stages' numbers under their own names ("scan numReads").

QLens also accepts plans with missing fields, unfamiliar stages, and 64-bit numbers in Extended JSON (`{ "$numberLong": "10000" }`). What it cannot read is still shown in the raw JSON. If it cannot read a plan at all, it says so and shows the raw output.

## PostgreSQL and MongoDB numbers are not comparable

| | PostgreSQL | MongoDB |
| --- | --- | --- |
| Estimate | Cost in planner units, estimated rows | None. Plans are compared by trial runs |
| Time | Milliseconds with three decimals, per loop, including children | Whole milliseconds, including stages below |
| Work | Rows, rows removed, 8 kB blocks | Documents and index keys examined, works |
| Repetition | Loops | None. A stage runs once per query |

So QLens keeps separate fields for each database. It does not convert a cost into time, call a "works" count a row count, or compare a PostgreSQL plan with a MongoDB plan by number. The tree structure and the way it is drawn are shared. The metrics are not.

## How QLens represents a plan

`POST /api/databases/:engine/explain` returns the usual execution details, the mode, and `plan`:

| Field | Contents |
| --- | --- |
| `nodes` | Every step, parents before children. Each has an `id` that is its path in the tree ("1" is the root, "1.2" its second child), `parentId`, `childIds`, `operation` as the database names it, `target`, `relation`, `index`, `role`, `facts` (conditions, keys, sort order) and `diagnostics` |
| per node, PostgreSQL | `estimate` (costs, rows, width), `actual` (loops, per-loop and total rows, per-loop and inclusive time, own time and share, whether the timing is exact), `rowsRemoved` (per loop and total), `buffers` |
| per node, MongoDB | `layer` (query or pipeline), `stats` (nReturned, time, docs and keys examined, everything else reported) |
| `raw`, per node | That node exactly as the database reported it, without its children |
| `summary` | Planning and execution time, total cost and rows (PostgreSQL). Collection, engine, totals and rejected plans (MongoDB) |
| `diagnostics` | All signals, for the plan and for each node |
| `raw` | The database's complete output, unchanged |

For an actual plan, `databaseDurationMs` holds the execution time that the database reported. For an estimated plan it stays `null`.

## Signals

QLens checks each plan for patterns that are often worth a look. **A signal is a clue, not a verdict.** A full scan of a small table is often the fastest plan, and a sort that a query needs is not a mistake. Each signal says what it saw and why it might matter.

Signals that need measurements appear only in actual plans. Warnings are drawn on the node and in the list. Notes add context.

| Code | Kind | When |
| --- | --- | --- |
| `PG_SELECTIVE_SEQ_SCAN` | Warning | A sequential scan discarded at least 1,000 rows and kept 10% or less |
| `PG_ROW_ESTIMATE` | Warning | Actual rows differ from the estimate by 10 times or more, and by at least 100 rows over all loops. Not reported for steps that stopped early, or for steps such as Gather and Sort that only pass on a child's error |
| `PG_REPEATED_SCAN` | Warning | A sequential scan ran more than once, for instance inside a correlated subquery. Parallel processes do not count as repeats |
| `PG_REPEATED_OPERATION` | Warning | Any step ran 1,000 times or more and took a quarter or more of the time |
| `PG_SORT_ON_DISK` | Warning | A sort did not fit in `work_mem` and used temporary files |
| `PG_HASH_BATCHES` | Warning | A hash table did not fit in `work_mem` and was split into batches |
| `PG_TEMP_FILES` | Warning | A step wrote temporary files for another reason |
| `PG_HEAP_FETCHES` | Note | An index-only scan still had to check many rows in the table |
| `PG_WORKERS_NOT_LAUNCHED` | Note | Fewer parallel workers started than were planned |
| `PG_HOTSPOT` | Note | One step took half or more of the execution time on its own |
| `PG_BLOCKS_READ` | Note | Some blocks were not in PostgreSQL's cache |
| `MONGO_SELECTIVE_COLLSCAN` | Warning | A collection scan examined at least 1,000 documents and returned 10% or less |
| `MONGO_BLOCKING_SORT` | Warning | A SORT stage or `$sort` sorted in memory instead of reading an index in order |
| `MONGO_USED_DISK` | Warning | A stage spilled to disk |
| `MONGO_LOOKUP_COLLSCAN` | Warning | A `$lookup` scanned the other collection for its matches |
| `MONGO_EXAMINED_RATIO` | Warning | The plan examined at least 1,000 keys or documents, and 10 or more for each one returned. Not reported for `$group` and other stages that summarise many documents into few |
| `MONGO_COLLSCAN` | Note | An estimated plan scans the whole collection with a filter |
| `MONGO_REJECTED_PLANS` | Note | Other plans were considered |
| `PLAN_UNREADABLE` | Note | QLens could not read the plan. The raw output is still shown |

## Using the plan view

1. Type a query in the Query Workspace and choose **Explain**. The estimated plan opens in the Execution plan tab, and in the Execution Plans section with more room. **Analyze** (`Ctrl+Shift+Enter`) runs the query and measures it, and fills the Profile tab too.
2. Choose **Actual** to run the query and measure it. Each kind of plan is kept, so switching back costs nothing.
3. Drag to pan and scroll to zoom. The buttons zoom and fit the whole plan. A large plan opens at a readable size, starting from the root.
4. The width of an edge shows how many rows or documents flow through it. Its label gives the number. Dashed edges feed a subplan or CTE.
5. The bar on each PostgreSQL node is its own share of the execution time. A border in the warning colour marks a signal. The coloured edge on the left marks how the step reads data: a full scan, index access or a join. Every node also names its kind, such as Sort or Aggregation.
6. Choose **Hide below** to collapse a subtree.
7. Select a node to see every metric in the panel on the right, with the estimate next to the actual values. **JSON** shows the node, or with nothing selected, the whole plan as the database returned it.
8. With nothing selected, the panel lists the plan's totals and all signals. Choose a signal to go to its node.

If you edit the query after explaining it, the plan is marked as out of date.

## How the parsers are tested

| Plans | Source | Tests |
| --- | --- | --- |
| 16 PostgreSQL plans | **Captured from PostgreSQL 16.15** on the small and large datasets by `server/tests/fixtures/plans/capture-postgres.ts`, which can capture them again | Tree structure, raw output kept, per-loop totals, own times adding up to the root, parallel, CTE, never-executed and early-stopping cases, operation names, and the expected signals for each plan |
| 8 MongoDB plans | **Constructed** from MongoDB's documented explain format, and marked `"source": "constructed"` | Classic and SBE trees, aggregation pipelines, missing fields, Extended JSON numbers, and the expected signals |
| Damaged plans | Every fixture with fields removed or changed at random, 40 times each | The parser never fails and always keeps the raw output |
| Real explain output | The 18 performance scenarios, explained through the whole application before and after adding their index | The parsers read the plan and find the expected scan types and indexes. The PostgreSQL ones ran against PostgreSQL 16.15. **The MongoDB ones have not been run against a real server yet** |

## Known limits

- MongoDB parsing has been tested only against constructed plans, not against output from MongoDB 8.0 itself. The integration tests do that once a MongoDB server is available.
- `EXPLAIN ANALYZE` measures each step, which adds overhead. The query alone is usually faster.
- An actual plan runs the query in full. A slow query is stopped at its time limit, and then there is no plan to show.
- Times in parallel plans, and in CTE Scans, are approximate, and are marked as such.
- Signal thresholds are fixed. They suit the demo dataset and are documented above.
