# Index advisor

QLens suggests indexes from evidence: a real execution plan, the structure of the query as the database's own parser reads it, the indexes that already exist, and the size of each table. Fixed rules turn that evidence into a recommendation, or into a note saying why an index would not help. There is no machine learning, no external service and no randomness, so the same plan always gives the same advice, and every piece of advice can be traced back to a rule.

The advisor never promises a speedup. It shows what the plan did, why an index could avoid that work, and what the index costs. After an index is created, explain the query again to see what changed.

## B-tree indexes in brief

Both PostgreSQL's default index and MongoDB's indexes are B-trees: sorted trees of keys, each pointing to a row or document. Three properties decide what they can do.

1. **They find a key, or a range of keys, by walking down a few levels** instead of reading the whole table. Reading 30 rows of 10,000 through an index touches a handful of pages, where a sequential scan reads all of them.
2. **Their entries are in key order.** Reading an index from one end returns rows already sorted, so a query with `ORDER BY ... LIMIT 20` can stop after 20 entries. An index can also be read backwards, so `(total_cents)` serves `ORDER BY total_cents DESC`.
3. **Each entry found by the index still costs a separate fetch of its row**, in no particular order, unless the index holds every column the query needs. That is why an index only pays off when it avoids most of the table. Fetching 90% of the rows one by one is slower than reading the table in order.

### Compound indexes

An index on `(customer_id, ordered_at)` is sorted by `customer_id`, then by `ordered_at` within each customer. That is like a phone book sorted by surname, then first name. It follows that:

- It serves `customer_id = 1`, and `customer_id = 1 AND ordered_at > X`, and `customer_id = 1 ORDER BY ordered_at`.
- It does not help `ordered_at > X` alone, any more than a phone book helps you find everyone called Priya.
- **Equality columns go first.** After `customer_id = 1`, the matching entries are one contiguous block, sorted by the next key.
- **Only one range column can narrow the search, and it goes last.** After `ordered_at > X`, the entries are no longer grouped by any later key, so a third key can only be checked entry by entry.
- **Sort columns go after the equality columns**, so that within the equality block the entries are already in sort order. A range on a different column before them would break that order.

MongoDB calls this the **Equality, Sort, Range** (ESR) guideline. The same reasoning applies to PostgreSQL's B-trees.

### What an index costs

| Cost | Why |
| --- | --- |
| Slower writes | Every `INSERT` and `DELETE`, and every `UPDATE` of an indexed column, must also change the index |
| Storage and memory | About one entry per row, which competes with table data for the cache |
| Building it | Reads the whole table. A plain `CREATE INDEX` in PostgreSQL blocks writes to the table until it finishes. `CREATE INDEX CONCURRENTLY` avoids that on a busy production table, at the cost of a slower build that cannot run in a transaction |
| Redundancy | `(customer_id)` is mostly redundant next to `(customer_id, ordered_at)`. Keeping both costs twice on every write |

Every recommendation lists these costs for its own table and columns.

## How a recommendation is made

1. **The plan.** QLens explains the query through the same safe path as Explain: validated, read-only, with a time limit. **Actual** (the default) runs the query, so the counts are measured. **Estimated** uses the planner's guesses. A recommendation says which it rests on.
2. **The query's structure.** For PostgreSQL, `libpg-query` parses the SQL with PostgreSQL's own parser, and the advisor reads the syntax tree. For MongoDB, it reads the parsed command. No text is matched, so `WHERE note = 'customer_id = 1'` is not mistaken for a filter on `customer_id`.
3. **The catalog.** The schema reader reports each index's keys in order, their directions, and whether the index is partial, unique, valid or a B-tree. It also reports each table's estimated row count.
4. **The rules**, below. Several rules can point to the same index. They are merged into one recommendation, and the extra rules are listed as related.
5. **The duplicate check.** If an existing index already serves the same keys, there is no recommendation, only a note.

### What the query analysis uses

| PostgreSQL | MongoDB | Used as |
| --- | --- | --- |
| `col = value`, `value = col` | `field: value`, `{ $eq: value }` | Equality |
| `col IN (...)` | `{ $in: [...] }` | Equality. In MongoDB, a range if a sort follows (see ESR) |
| `<`, `<=`, `>`, `>=`, `BETWEEN` | `$gt`, `$gte`, `$lt`, `$lte` | Range |
| `a.x = b.y` | | Join |
| `a.x = b.y AND b.y = 5` | | `a.x = 5`, derived as PostgreSQL derives it |
| `ORDER BY` plain columns | `sort`, or `$sort` at the start of a pipeline | Sort |
| `LIMIT n` | `limit`, or `$limit` at the start | Limit |

A value is anything without a column in it, so `ordered_at > now() - interval '7 days'` is a range. The parts that are not used are reported in the advice, with the reason: conditions inside `OR` or `NOT`, functions on columns such as `lower(email)`, `LIKE`, `IS NULL`, `<>`, subqueries, `WITH` queries, `UNION`, and in MongoDB `$or`, `$ne`, `$regex` and `$exists`. Only the start of a MongoDB pipeline counts, up to the first stage that reshapes documents, because only those stages can use an index.

## The limits

| Limit | Value | Why |
| --- | --- | --- |
| Smallest table or collection | 1,000 rows or documents | Reading all of a smaller table is cheap, and an index mostly adds upkeep |
| Selective | The scan keeps at most 10% of what it reads | Above that, fetching rows one by one through an index is usually slower than reading the table in order |
| Rows avoided | At least 1,000 | Below that, the gain is too small to justify the upkeep |
| `LIMIT` for a sort index | At most 1,000 | The index only helps if the scan can stop early |
| Lookups for a join | At most 1,000 from the other side | Each lookup is one index search |
| Examined per returned (MongoDB) | 10 or more, and at least 1,000 examined | A lower ratio is normal |

The limits are deliberately conservative. An unnecessary index is a cost on every write, forever. A missed index is a missed opportunity, and the plan still shows the problem.

## PostgreSQL rules

The examples are real advice for the demo dataset, with 10,000 orders.

### PG_EQUALITY_FILTER

A sequential scan that discards most of the rows it reads, with an equality condition on the table, and no index starting with that column.

```sql
SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42;
```

Evidence: *Seq Scan on orders read 10,000 rows and kept 30 (0.30%), discarding 9,970 with its filter.* Recommendation: `orders (customer_id)`.

The same column can deserve an index for one value and not for another. `status = 'pending'` keeps 0.56% and gets `orders (status)`. `status = 'delivered'` keeps 90.4% and gets the note `PG_UNSELECTIVE_SCAN` instead.

### PG_RANGE_FILTER

The same, for a range. `ordered_at >= '2025-03-03' AND ordered_at < '2025-03-10'` keeps 84 of 10,000 rows and gets `orders (ordered_at)`. Two conditions on one column form one range.

### PG_MULTI_COLUMN_FILTER

The same, with conditions on several columns. Equality columns come first, in the order the query writes them, then at most one range column. Further range conditions are named in the limitations, because they cannot narrow a B-tree search.

### PG_FILTER_THEN_SORT

A selective filter on equality columns, with an `ORDER BY` on the same table. The sort columns follow the equality columns.

```sql
SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 1 ORDER BY ordered_at DESC LIMIT 10;
```

Recommendation: `orders (customer_id, ordered_at)`. Within one customer the index is in date order, and read backwards it gives `DESC`. Directions are kept only when they are mixed, as in `ORDER BY a, b DESC`, because an index read backwards reverses every key at once.

A range on another column would break the sort order, so then the range wins and the limitations say that PostgreSQL will still sort the few matching rows. `NULLS FIRST` or `NULLS LAST` on a column that allows NULL leaves the sort out, with a note.

### PG_SORT_LIMIT

An `ORDER BY` with a small `LIMIT`, on a single table, where the filter is not selective or there is none.

```sql
SELECT id, customer_id, total_cents FROM orders ORDER BY total_cents DESC LIMIT 20;
```

Evidence: the Sort step (top-N heapsort) ordered every row to return 20. Recommendation: `orders (total_cents)`. An unselective equality is put in front, because `(status, total_cents)` serves `WHERE status = 'delivered' ORDER BY total_cents LIMIT 20` completely.

Without a `LIMIT`, the note `PG_SORT_ALL_ROWS` explains why sorting is usually cheaper than reading every row in index order.

### PG_JOIN_COLUMN

A join where PostgreSQL reads a whole table to find a few matching rows, and no index starts with the join column. The evidence is one of:

- the scan filters on a value derived from the join, as in the demo's join scenario: `JOIN order_items i ON i.product_id = p.id WHERE p.id = 321` gives *Seq Scan on order_items read 23,344 rows and kept 23*,
- a hash join that produced few rows from a small other side, but read all of the table,
- a nested loop whose inner side scanned the table once per outer row, or which produced few rows from a full scan.

Recommendation: `order_items (product_id)`. When the column is a foreign key, the reason says so: PostgreSQL does not index foreign keys by itself.

### PG_EXTEND_INDEX

An index scan that finds many rows, followed by a filter that discards most of them. The recommendation is a compound index over all the filtered columns, equality first.

With an index on `ordered_at` only, `WHERE ordered_at >= '2025-01-01' AND status = 'pending'` gives: *Index Scan on orders found 6,275 rows through fixture_ordered_at_idx, and its filter discarded 6,219 of them, keeping 56.* Recommendation: `orders (status, ordered_at)`. This rule needs measured numbers, so an estimated plan never triggers it.

### Notes: when the answer is no

| Note | Meaning |
| --- | --- |
| `PG_SMALL_TABLE` | Below 1,000 rows |
| `PG_UNSELECTIVE_SCAN` | The filter keeps more than 10%. A sequential scan is the right plan |
| `PG_NOT_INDEXABLE` | The filter cannot use a plain index, for example `lower(email) = ...`. An expression index could, which the advisor does not suggest |
| `PG_SORT_ALL_ROWS` | A sort without a small `LIMIT` |
| `PG_SORT_NULLS` | An explicit `NULLS` order on a nullable column |
| `PG_ALL_ROWS_NEEDED` | The query uses every row it reads, as in a full aggregation |
| `PG_ALREADY_INDEXED` | An index already covers these keys. If the plan does not use it, PostgreSQL judged another way cheaper. After many changes to a table, `ANALYZE` refreshes the statistics it judges by |
| `PG_NO_CANDIDATE` | Nothing in the plan pointed to a missing index |

## MongoDB rules

The MongoDB rules have been tested against plans built from MongoDB's documented explain format. The integration tests run them against MongoDB 8.0, but have not yet run on a real server.

### MONGO_SELECTIVE_COLLSCAN

A `COLLSCAN` that examined at least 1,000 documents and returned at most 10%. The keys follow ESR. `{ "find": "orders", "filter": { "customerId": 42 } }` gets `{ customerId: 1 }`.

MongoDB differs from PostgreSQL here: it uses an index whenever one exists, even when the filter matches 90% of the collection. So an unnecessary index can make a query slower, and the note `MONGO_UNSELECTIVE_COLLSCAN` says so.

### MONGO_UNINDEXED_FILTER

The same, from an estimated plan. MongoDB's `queryPlanner` output contains no counts, so the advisor cannot tell whether the filter is selective. The recommendation says this, and suggests using Actual.

### MONGO_EXAMINED_RATIO

An index is used, but MongoDB examined at least 10 keys or documents for each one returned, and at least 1,000 in total. That means the index narrowed the search by some fields, and the rest were checked document by document. The recommendation is an ESR index over all the filtered fields, provided it differs from the index in use.

### MONGO_BLOCKING_SORT

A `SORT` stage, which collects every input document before returning the first, with a limit of at most 1,000. The recommendation puts the equality fields first and the sort fields after them, so documents come out of the index in order. An index on `customerId` alone serves `{ customerId: 1 }`, but not `sort: { orderedAt: -1 }` as well, so the advisor suggests `{ customerId: 1, orderedAt: 1 }`, and names `customerId_1` as mostly redundant afterwards.

Without a limit, the note `MONGO_SORT_ALL` explains that every document is needed anyway. An index would still avoid the in-memory sort, which matters near MongoDB's 100 MB sort memory limit.

### MONGO_ESR_ORDER

Not a trigger, but the rule for ordering compound keys: equality fields, then sort fields, then one range field. `$in` counts as an equality, unless a sort follows it: its results then come in several blocks, one per value, which breaks the sort order, so it goes after the sort keys like a range. This rule is listed as related on every recommendation with more than one key.

Fields inside arrays, such as `items.productId`, make a multikey index, with one entry per array element. The limitations say so, and that a compound index can contain at most one array field.

### Notes: when the answer is no

| Note | Meaning |
| --- | --- |
| `MONGO_SMALL_COLLECTION` | Below 1,000 documents |
| `MONGO_UNSELECTIVE_COLLSCAN` | The filter keeps more than 10% |
| `MONGO_ALL_DOCUMENTS` | No filter at the start of the command that an index could use |
| `MONGO_SORT_ALL` | An in-memory sort without a small limit |
| `MONGO_NOT_INDEXABLE` | Conditions such as `$or`, `$ne` or `$regex` were not considered |
| `MONGO_ALREADY_INDEXED` | An index already covers these fields |
| `MONGO_UNKNOWN_COLLECTION`, `MONGO_NO_CANDIDATE` | Not a demo collection, or nothing in the plan pointed to a missing index |

## Duplicate detection

Before recommending, the advisor compares the candidate with every existing index on the table:

- **Covered:** an existing index whose first keys are the candidate's. The equality keys may be in any order, since `(a, b)` serves `a = 1 AND b = 2` as well as `(b, a)`. After them, the order must match. For sort keys the directions must match, or all be reversed.
- **Not counted:** partial indexes, invalid ones, indexes that are not B-trees, expression keys, and in MongoDB sparse, text, hashed and geospatial indexes. None of them can serve every query on their keys.
- **Superseded:** an existing index whose keys are the start of the recommendation, which would make it mostly redundant. It is named in the trade-offs, never dropped automatically. Unique and primary key indexes are never named, because they enforce rules.

Creating an index runs a similar check: the same keys, in the same or fully reversed directions, are refused as a duplicate, and an existing longer index that starts with the same keys produces a warning.

## Creating and dropping indexes

The Index Advisor section, and the recommendation inspector in the Query Workspace, can create a recommended index, and drop indexes that QLens created, on the local demo dataset.

### Least privilege

| Who | Can | Cannot |
| --- | --- | --- |
| Query user (`qlens_app`) | Read the shop | Write anything, or create an index |
| Maintenance user (`qlens_maint`) | Create and drop indexes on the shop tables, read and add to the change log | Sign in as a superuser, read QLens's other data, change or delete the change log |

The maintenance connections are separate pools, signed in as their own users, and used only by the index controls.

PostgreSQL has no privilege for creating an index: only a table's owner may. So `npm run db:seed` makes the shop tables belong to a role that cannot sign in, `qlens_shop_owner`, and makes `qlens_maint` a member. Ownership also allows changing the tables themselves, so the server sends only commands it generated itself (below). In MongoDB, `qlensIndexMaintenance` is a custom role with exactly the actions `createIndex`, `dropIndex`, `listIndexes` and `listCollections` on the shop, and `find` and `insert` on the change log. It cannot read a single document.

### Generated commands only

The API accepts a structured request, never a command:

```json
{ "action": "create", "target": "orders", "columns": [{ "name": "customer_id", "order": "asc" }] }
```

The server checks the names against strict patterns, then against the catalog: the table must be in the `shop` schema, or the collection one of the three demo collections, and every column must exist. It then builds the command itself, quoting every identifier:

```sql
CREATE INDEX "qlens_orders_customer_id_idx" ON "shop"."orders" USING btree ("customer_id")
```

The request schema is strict, so a request with an extra field such as `command` is refused.

### Two steps with confirmation

1. `POST /api/indexes/:engine/prepare` validates the request, generates the command and returns it with a confirmation token. Nothing runs.
2. The page shows the command and the warnings. Only the dialog's **Create index** or **Drop index** button continues.
3. `POST /api/indexes/:engine/apply` with the token runs the prepared command.

A token works once, expires after two minutes, and belongs to one database. Everything is checked again when it is applied, because something may have changed in between. One change runs at a time, across both databases, and none while a benchmark runs.

### What can never be dropped

An index can be dropped from the page only if all of these hold:

- its name starts with `qlens_`,
- the change log records that QLens created it, and not that it was dropped since,
- it is not a primary key, not unique, and no constraint depends on it,
- in PostgreSQL, it carries the comment QLens writes on its indexes, `Created by QLens. Safe to drop.`

So the dataset's own indexes, indexes added by hand, and even an index added by hand with a QLens-like name and comment are all refused. In PostgreSQL the checks run again inside the transaction that drops the index.

### The change log

Every create and drop is recorded, including attempts the database refused, with the exact command, the outcome, any error message and the duration. PostgreSQL keeps it in `qlens_meta.index_changes`, and MongoDB in the `index_changes` collection of `qlens_meta`. Both survive `db:reset`. A reset drops the demo tables, and with them any index QLens created. The log still shows those indexes as created.

### API

| Endpoint | Purpose |
| --- | --- |
| `POST /api/databases/:engine/advise` | `{ query, mode = "actual", timeoutMs }`. Returns the plan, `recommendations` and `notes` |
| `GET /api/indexes/:engine` | The indexes on the demo dataset, whether each can be dropped and why not, and the last 50 changes |
| `POST /api/indexes/:engine/prepare` | `{ action: "create", target, columns }` or `{ action: "drop", target, indexName }` |
| `POST /api/indexes/:engine/apply` | `{ confirmationToken }` |

| Error code | Meaning |
| --- | --- |
| `INVALID_INDEX` (400) | A name breaks the rules, or a column does not exist |
| `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED` (400) | Prepare the change again |
| `INDEX_PROTECTED` (403) | The index may not be dropped. The message says why |
| `UNKNOWN_TARGET`, `INDEX_NOT_FOUND` (404) | Not a demo table or collection, or no such index |
| `INDEX_EXISTS`, `INDEX_CHANGE_RUNNING` (409) | Duplicate keys, or another change is running |
| `ACTIVITY_RUNNING` (409) | A benchmark is running. Index changes wait, so they cannot change a plan mid-benchmark. The confirmation is not used up: apply again when the benchmark finishes, if the confirmation has not expired |
| `INDEX_CONTROLS_DISABLED`, `INDEX_CONTROLS_NOT_READY` (503) | No maintenance user in `.env`, or `db:seed` has not set it up |

## How the advisor is tested

| What | How |
| --- | --- |
| Query analysis | Unit tests on PostgreSQL's real parse trees: every condition type, aliases, ambiguity, derived equalities, and what is ignored |
| PostgreSQL rules | 17 cases with plans and catalog metadata captured from PostgreSQL 16, in `server/tests/fixtures/advisor`. All nine scenarios in both modes, plus cases for each rule and note |
| MongoDB rules | Plans built from the documented explain format, and small plans for ESR ordering |
| Duplicate detection, names, commands | Unit tests, including attempts to inject SQL through names |
| Confirmation and protection | Unit tests with a fake maintenance connection, and API tests |
| Real databases | Integration tests advise on every scenario, create the recommended index through the controls, check that the plan then uses it, drop it, and check the change log, the protections and the roles' privileges. The PostgreSQL ones pass on the small, medium and large datasets. **The MongoDB ones have not yet run on a real server** |

## Limits of the advisor

- It looks at one query at a time. A real workload has many queries, and an index that helps one may be a cost to the others.
- It does not suggest partial, expression, covering (`INCLUDE`), hash, GIN or text indexes, or separate indexes for each branch of an `OR`.
- In PostgreSQL, equality columns keep the order of the query. A more selective column first can be better when other queries filter on it alone.
- It does not analyse queries inside `WITH`, `UNION` or subqueries.
- Its limits are fixed numbers that suit the demo dataset.
- PostgreSQL's planner and MongoDB's plan selection make the final decision. Explain the query again after creating an index.
