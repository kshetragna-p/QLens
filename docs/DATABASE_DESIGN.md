# Database design

The demo dataset is an online shop, stored in PostgreSQL and in MongoDB. Both hold the same facts, generated from the same seed, so their behaviour can be compared.

## PostgreSQL

### ER diagram

```mermaid
erDiagram
    categories |o--o{ categories : "parent of"
    categories ||--o{ products : "contains"
    customers ||--o{ orders : "places"
    orders ||--|{ order_items : "consists of"
    products ||--o{ order_items : "sold as"
    orders ||--|{ payments : "paid by"

    categories {
        integer id PK
        integer parent_id FK "null for a top-level category"
        text name UK
    }
    customers {
        integer id PK
        text full_name
        text email UK
        text city
        char(2) country_code
        timestamptz signed_up_at
    }
    products {
        integer id PK
        integer category_id FK
        text sku UK
        text name
        integer price_cents
        boolean is_active
        timestamptz created_at
    }
    orders {
        integer id PK
        integer customer_id FK
        text status
        text shipping_city
        char(2) shipping_country
        integer total_cents
        timestamptz ordered_at
    }
    order_items {
        integer order_id PK, FK
        integer product_id PK, FK
        integer quantity
        integer unit_price_cents
    }
    payments {
        integer id PK
        integer order_id FK
        text method
        text status
        integer amount_cents
        timestamptz created_at
        timestamptz paid_at "null if no money moved"
    }
```

The diagram says that every order has at least one item and one payment. Foreign keys cannot express "at least one", so the generator ensures it and `npm run db:inspect` checks it.

The tables are defined in `database/postgres/shop/tables.sql`, and their keys in `constraints.sql`.

### Choices worth explaining

| Choice | Reason |
| --- | --- |
| `order_items` has the key `(order_id, product_id)` | A product appears once per order, with a quantity. The key enforces that, and its index also finds the items of an order |
| `unit_price_cents` is stored on the item | It is the price paid. Reading it from `products` would rewrite old orders whenever a price changes |
| `total_cents` is stored on the order | Listing orders then needs no join. The cost is a copy that could disagree with the items, so `db:inspect` checks it |
| `shipping_city` is stored on the order | An order went where it went, even if the customer moves later |
| Categories refer to themselves | "Electronics" contains "Phones". One table holds both levels |
| Payments are a separate table | An order can have a failed payment and then a successful one |
| `ON DELETE CASCADE` on items, not on payments | An item means nothing without its order. A record of money should not disappear by accident |
| Money is an integer number of cents | Exact, compact, and identical in both databases. `numeric(12,2)` would be exact too, but slower. Floating point is never right for money |
| `timestamptz`, not `timestamp` | It stores a moment in time. `timestamp` stores a clock reading with no place |
| `text` with a `CHECK`, not an `ENUM` | Changing the list later is simpler |

A `CHECK` can also connect two columns. `payments_paid_at_matches_status` requires a payment time exactly when money moved, so "captured, but never paid" cannot be stored.

## MongoDB

Three collections, defined in `database/mongodb/collections.ts`. An order looks like this:

```json
{
  "_id": 1,
  "customerId": 55,
  "status": "delivered",
  "shipTo": { "city": "Chennai", "country": "IN" },
  "totalCents": 8099,
  "orderedAt": { "$date": "2024-01-01T02:14:08.515Z" },
  "items": [
    { "productId": 20, "name": "Compact shirts 20", "quantity": 1, "unitPriceCents": 8099 }
  ],
  "payments": [
    { "method": "debit_card", "status": "captured", "amountCents": 8099,
      "createdAt": { "$date": "2024-01-01T02:14:08.515Z" }, "paidAt": { "$date": "2024-01-01T02:14:26.515Z" } }
  ]
}
```

### Embed or refer?

| Data | Choice | Reason |
| --- | --- | --- |
| Items in an order | **Embedded** | Few, belong to one order, never change, always read with it |
| Payments in an order | **Embedded** | The same |
| Address in a customer | **Embedded** | One per customer |
| Category in a product | **Embedded copy** | 40 categories that hardly change, shown with every product |
| Customer of an order | **Reference** | Customers change by themselves, and can have any number of orders |
| Product of an item | **Reference, plus a copy of the name** | The reference allows joining. The copy shows an order without a second query |

### Why this differs from the relational design

A relational design starts from the **facts**: store each one once, and let queries combine them in any way. A document design starts from the **reads**: store together what is read together.

| | PostgreSQL | MongoDB |
| --- | --- | --- |
| Show one order completely | Read 4 tables: orders, items, products, payments | Read 1 document |
| Rename a category | Update 1 row | Update every product in it |
| Revenue by category | Join and group | `$unwind`, group, then `$lookup` |
| An order for a missing customer | Rejected by the foreign key | Accepted. Only `db:inspect` finds it |
| Structure of a record | Always enforced | Enforced only because a `$jsonSchema` validator was added |

Neither is better in general. The document model trades cheap reads of whole orders for more work when shared facts change.

## The generator

`scripts/dataset/generator` creates plain objects. It knows nothing about either database.

| Size | Orders | Customers | Products | Order items | Payments |
| --- | --- | --- | --- | --- | --- |
| `small`, the default | 10,000 | 2,000 | 500 | 23,344 | 10,545 |
| `medium` | 100,000 | 20,000 | 5,000 | 231,733 | 105,568 |
| `large` | 500,000 | 100,000 | 25,000 | 1,159,133 | 527,655 |

These are exact counts for the default seed, 42.

### What makes it realistic

| Property | In the data |
| --- | --- |
| Purchase frequency | The top 1% of customers place 12% of orders. About 14% never order |
| Locations | 22 cities. Mumbai, Delhi and Bengaluru lead, with a long tail |
| Categories | 8 groups with 32 subcategories. Clothing has 28% of the weight, Garden 2% |
| Prices | Many cheap products and a few expensive ones. 15% of items are sold at a discount |
| Dates | Two years to 31 December 2025, with growth and a peak every November |
| Status | 90% delivered. Pending and shipped are rare and only among recent orders |
| Payment methods | UPI leads in India and is never used elsewhere. 6% of online payments fail first |

The skew matters. With evenly spread values, an index would help every query equally, and the planner would have nothing to decide.

### How it stays reproducible

- A seeded generator, Mulberry32, replaces `Math.random()`. Customers, products and orders each have their own stream.
- Dates are fixed. The current time is never used.
- Only operations with exactly defined results are used. `Math.pow` and `Math.log` may differ in the last digit between JavaScript engines, so the skew comes from multiplication.
- A test compares a SHA-256 hash of the whole small dataset with a recorded value. It fails if one value changes, on any computer.

### How it stays fast

- **Batches.** Orders are created and sent 5,000 at a time, so 500,000 never sit in memory together.
- **PostgreSQL:** each column of a batch is one array parameter, and `unnest()` turns the arrays into rows. A batch is 3 statements, not about 22,000.
- **MongoDB:** `insertMany` with `ordered: false`.
- **Keys last.** Primary keys, unique constraints and foreign keys are added after the rows. For the large dataset this took 9 s instead of 21 s.

PostgreSQL loads in one transaction, so a failure leaves the previous dataset in place. MongoDB is loaded in steps, so after a failure run the command again.

After loading, `VACUUM (ANALYZE)` runs. `ANALYZE` collects the statistics behind the planner's estimates. `VACUUM` marks pages as fully visible, without which an index-only scan still has to visit the table.

## Commands

```powershell
npm run db:seed                       # small, both databases
npm run db:seed medium
npm run db:seed large postgres        # one database only
npm run db:seed small seed=7          # different data, same shape
npm run db:inspect                    # counts, indexes, fingerprints and integrity checks
npm run db:reset                      # removes the demo dataset, keeps QLens's own data
npm run db:destroy                    # deletes the Docker volumes: EVERYTHING, history included
```

Seeding replaces the current dataset and removes any index you added to it. A **fingerprint** changes if any value in a table changes, so two computers can compare theirs.

## Application data is separate

| | Demo dataset | QLens's own data |
| --- | --- | --- |
| PostgreSQL | schema `shop` | schema `qlens_meta` |
| MongoDB | database `qlens` | database `qlens_meta` |
| Removed by `db:seed` and `db:reset` | Yes | **No** |
| Visible to queries in QLens | Yes | **No**, the role has no rights on it |

`qlens_meta` records each load, and since Phase 8 it holds QLens's own records. The tests prove that a reset or reseed does not delete them.

| Table in `qlens_meta` | Holds | Kept |
| --- | --- | --- |
| `dataset_loads` | Each `db:seed`: size, seed, counts, fingerprints | Always |
| `query_history` | One row per run, explain, analysis or benchmark: engine, action, mode, query text, time, status, duration and **what measured it** (`application` or `database`), database time, row count, a `metrics` JSONB of the numbers the response carried, error code and message, and the benchmark it records | The newest 10,000 |
| `plan_snapshots` | The parsed plan of an explain or analysis, one per history entry, deleted with it (`ON DELETE CASCADE`) | With its entry |
| `benchmark_results` | Each finished benchmark as a JSONB document, without raw plan output, with an optional `tag` such as `lab:pg-join:small:before` | Until deleted |
| `saved_queries` | A name, engine and query text. A name is unique per engine | Until deleted |
| `monitoring_samples` | One sample of counters and a few gauges per engine every 10 s while Monitoring is open | 24 hours |

Result rows are **never** stored: a run keeps its row count only. A history entry that records a benchmark points at `benchmark_results`; deleting the benchmark sets that pointer to null (`ON DELETE SET NULL`).

The schema file replaces the Phase 2 placeholder `query_history` table once, if it still has the old shape. Nothing ever wrote to it.

`qlens_meta.index_changes` (a collection of the same name in MongoDB) logs every index created or dropped from QLens. [INDEX_ADVISOR.md](INDEX_ADVISOR.md) describes it.

## Users and roles

| User | PostgreSQL | MongoDB | Created by |
| --- | --- | --- | --- |
| Administrator (`qlens_admin`) | Superuser | root | The container, on first start. Used only by the `db:*` scripts |
| Queries (`qlens_app`) | `SELECT` on the shop | `read` on `qlens` | The container's init scripts |
| Index maintenance (`qlens_maint`) | Member of `qlens_shop_owner`, which owns the shop tables. `SELECT` and `INSERT` on `index_changes` | Role `qlensIndexMaintenance`: create, drop and list indexes, and `find` and `insert` on `index_changes` | `db:seed`, every time, when `*_MAINT_*` is set in `.env` |
| QLens records (`qlens_meta`) | `SELECT`, `INSERT`, `UPDATE`, `DELETE` on the five tables above and their sequences. No rights on `shop` or `index_changes` | Not used | `db:seed`, when `POSTGRES_META_*` is set in `.env` |
| Monitoring (MongoDB) | | Role `qlensMonitoring`, granted to the app user: `serverStatus` on the cluster, and `collStats`, `dbStats` and `indexStats` on `qlens` | `db:seed`, when `MONGO_APP_USER` is set |

PostgreSQL's statistics views need no extra grant: any user can read its own database's counters and sizes. Sessions of other roles show no state, so Monitoring counts them as hidden. `db:seed` also runs `CREATE EXTENSION IF NOT EXISTS pg_stat_statements`, which works only if the server loaded the library at start; `docker-compose.yml` starts PostgreSQL with `shared_preload_libraries=pg_stat_statements`. If that fails, seeding warns and carries on, and Monitoring says why the statement list is missing.

PostgreSQL lets only a table's owner create an index on it, so seeding gives the shop tables to `qlens_shop_owner`, a role that cannot sign in. The maintenance user inherits its rights through membership. It is not a superuser, and it cannot read QLens's other data.

## Index strategy

Only essential indexes exist: primary keys and unique constraints, which cannot work without one.

| Table | Indexes |
| --- | --- |
| `categories` | `id`, `name` |
| `customers` | `id`, `email` |
| `products` | `id`, `sku` |
| `orders` | `id` |
| `order_items` | `(order_id, product_id)` |
| `payments` | `id` |

**PostgreSQL does not index foreign keys.** It requires an index on the referenced side, which is the primary key, but not on the referring side. `orders.customer_id`, `order_items.product_id` and `payments.order_id` therefore have none. This is one of the most common performance mistakes in real systems.

MongoDB has `_id` on each collection, `customers.email` and `products.sku`.

## Performance scenarios

The scenarios are in `database/postgres/scenarios.ts` and `database/mongodb/scenarios.ts`. The Demo Lab offers them, with Analyze, Open and Benchmark for each. An integration test reads the plan of each one, creates its index, reads the plan again and removes the index.

| Scenario | Shows | Index | Before | After |
| --- | --- | --- | --- | --- |
| Orders of one customer | Selective filter, sequential scan | `orders (customer_id)` | 13.1 ms | 0.10 ms |
| Delivered orders | Unselective filter: the index is **ignored** | `orders (status)` | 51.5 ms | 51.9 ms |
| Pending orders | The same index, now useful | `orders (status)` | 13.7 ms | 0.33 ms |
| Orders in one week | Range | `orders (ordered_at)` | 17.1 ms | 0.56 ms |
| The 20 largest orders | Sort | `orders (total_cents)` | 36.8 ms | 0.012 ms |
| Latest orders of one customer | Compound index: filter and sort | `orders (customer_id, ordered_at)` | 13.7 ms | 0.011 ms |
| Who bought one product | Join on a foreign key | `order_items (product_id)` | 22.7 ms | 0.77 ms |
| Revenue in one month | Aggregation, covering index | `orders (ordered_at) INCLUDE (total_cents)` | 16.7 ms | 2.4 ms |
| Revenue by category | Aggregation that must read everything | none helps | 1,422 ms | |

Each time is one `EXPLAIN ANALYZE` execution time with a warm cache: large dataset, PostgreSQL 16.15, Linux, 2 CPU cores. Expect other numbers on your computer. The change of plan is what repeats, and it was confirmed at all three sizes.

The MongoDB scenarios are the same questions, with an array field in place of the join. One difference is worth trying: for delivered orders, PostgreSQL ignores the index on `status` because it estimates that reading the table is cheaper. MongoDB 8.0 does not compare the two costs, and uses the index because it exists.

## Example queries

All orders of one customer with what they bought:

```sql
SELECT o.id, o.ordered_at, p.name, i.quantity, i.unit_price_cents
FROM orders o
JOIN order_items i ON i.order_id = o.id
JOIN products p ON p.id = i.product_id
WHERE o.customer_id = 42
ORDER BY o.ordered_at DESC, p.name;
```

In MongoDB the items are already there:

```json
{ "find": "orders", "filter": { "customerId": 42 }, "sort": { "orderedAt": -1 } }
```

Customers who never ordered:

```sql
SELECT count(*)
FROM customers c
WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);
```

Share of failed payments by method:

```sql
SELECT method,
       count(*) AS payments,
       round(100.0 * count(*) FILTER (WHERE status = 'failed') / count(*), 1) AS failed_percent
FROM payments
GROUP BY method
ORDER BY failed_percent DESC;
```

## Schema API

`GET /api/databases/:engine/schema` reads the live database, so it always shows what is really there.

- **PostgreSQL:** tables, columns with types, primary keys, foreign keys with their delete rule, and indexes with size, method, key columns in order with their directions, INCLUDE columns, and whether each is partial, valid or behind a constraint.
- **MongoDB:** collections, indexes with their key pattern and whether each is unique, partial or sparse, and fields inferred from 100 sampled documents, with how often each appears.

Row counts come as `{ "estimated": 10000, "exact": null }`. An estimate costs nothing, but can be out of date. Add `?counts=exact` to count every row. The page writes "about" in front of an estimate.
