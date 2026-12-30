# The query engine

How a query travels from the editor to a database and back, what protects the data on the way, and the API. Every result comes from a real execution. Nothing is cached, simulated or estimated.

## The life of a query

```
Browser            Ctrl+Enter
   |  POST /api/databases/postgres/query   { "query": "SELECT ...", "maxRows": 100 }
   v
1  request-logger      gives the HTTP request an ID
2  express.json        reads the body: JSON only, 100 kB at most
3  controller          checks engine, query, maxRows and timeoutMs with Zod
4  QueryService        gives the execution a queryId and starts the clock
5  validator           PostgreSQL: parses the SQL.  MongoDB: checks operators and stages
6  ConcurrencyLimiter  takes one of 5 slots, or answers 429
7  adapter             runs the query, reads a limited result, cleans up
8  QueryService        adds duration, row count and truncation, and writes a log line
   |
   v
Browser            { "queryId": "...", "rowCount": 42, "columns": [...], "rows": [...] }
```

A failure at any step becomes a typed error. `middleware/error-handler.ts` turns all of them into one JSON shape.

| Step | File in `server/src` |
| --- | --- |
| 3 | `controllers/database.controller.ts`, `validators/query.validator.ts` |
| 4, 8 | `services/query.service.ts` |
| 5 | `validators/sql-statement.validator.ts`, `validators/mongo-command.validator.ts`, `validators/mongo-operators.validator.ts` |
| 6 | `utils/concurrency-limiter.ts` |
| 7 | `adapters/postgres/query-runner.ts`, `adapters/mongodb/query-runner.ts`. For plans: `explain-runner.ts` in each, then `plans/` |

`/explain` follows the same path. Step 7 asks for the plan, and the parsers in `server/src/plans` turn it into the plan model.

What is allowed is listed once, in `config/query-rules.ts`. The validators enforce those lists and the API returns them.

## PostgreSQL

### Two layers with different purposes

**The validator gives clear messages.** It parses the text with PostgreSQL's own parser, compiled to WebAssembly (`libpg-query`), and walks the syntax tree. It accepts one `SELECT`, `WITH ... SELECT`, `EXPLAIN` or `SHOW`, and refuses writes at any depth.

Regular expressions cannot do this. These three all contain `DELETE`, and only one of them deletes:

```sql
SELECT 'DELETE FROM orders';                                          -- text
SELECT 1 AS "delete";                                                 -- a name
WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d;           -- a real delete
```

**The database keeps the data safe.** These guards hold even if the validator has a mistake:

| Guard | What it stops |
| --- | --- |
| A role with `SELECT` rights only | Any write, however it is written |
| `BEGIN TRANSACTION READ ONLY`, always rolled back | Writes, and settings leaking into the next query |
| The extended protocol, which accepts one statement | `SELECT 1; DROP TABLE orders` |
| `statement_timeout` | Queries that never end |
| `REVOKE` on `pg_terminate_backend` | A query that ends QLens's other connections |

The integration tests send writes straight to the adapter, past the validator, to prove that this layer works alone.

### Running it

1. Borrow a connection from the pool.
2. `BEGIN TRANSACTION READ ONLY`, then set `statement_timeout` for this transaction.
3. Open a cursor on the **unchanged** query and read up to 200 rows at a time.
4. Stop at `maxRows`, at 5 MB, or at the end of the result.
5. `ROLLBACK`, then `DISCARD ALL`, and return the connection.

**Why a cursor and not `LIMIT`?** Adding `LIMIT` could make PostgreSQL choose another plan. QLens would then measure a query that nobody wrote.

**Why `DISCARD ALL`?** Pooled connections are shared. `ROLLBACK` undoes settings, but a session advisory lock survives it and would block somebody else.

**Values are returned as PostgreSQL wrote them.** The driver would turn `DATE '2024-03-01'` into a JavaScript date at local midnight, which in India becomes 29 February in UTC. Large integers would be rounded as JavaScript numbers.

## MongoDB

### Input is data, never code

A query is one JSON document in Extended JSON:

```json
{ "find": "orders", "filter": { "status": "pending" }, "projection": { "items": 0 }, "sort": { "orderedAt": -1 }, "limit": 10 }
```

```json
{ "countDocuments": "orders", "filter": { "orderedAt": { "$gte": { "$date": "2025-06-01T00:00:00Z" } } } }
```

```json
{ "aggregate": "orders", "pipeline": [ { "$group": { "_id": "$status", "orders": { "$sum": 1 } } } ] }
```

`db.orders.find()` is JavaScript. Supporting it would mean executing user input, so QLens has no `eval` and no shell. `countDocuments` returns one document, `{ "count": 56 }`.

### Validation

| What | Rule |
| --- | --- |
| Options | Only known ones. A misspelled `filtr` is an error, not a query that matches everything |
| Collections | Must exist, including those in `$lookup`, `$graphLookup` and `$unionWith`. `system.` collections are refused |
| Filter operators | Must be on the list |
| Pipeline stages | Must be on the list, also inside `$lookup`, `$unionWith` and `$facet` |
| `$out`, `$merge` | Refused at any depth. They write |
| `$where`, `$function`, `$accumulator` | Refused at any depth. They run JavaScript inside MongoDB |
| Other expression operators | Passed on. They only compute a value, and MongoDB reports unknown ones |

Errors name the place, for example `pipeline[1].$lookup.pipeline[0].$out: $out writes to a collection.`

**Why check that collections exist?** MongoDB treats a misspelled collection as an empty one. The result would be "no documents", which looks like an answer.

A second layer applies here too: the user has the `read` role only, and `maxTimeMS` stops the command inside MongoDB.

## Limits

| Limit | Value | Protects |
| --- | --- | --- |
| Rows or documents | 100 by default, 1,000 at most | Browser and server memory |
| Result size | 5 MB | The same, when rows are wide. Counted while reading |
| One reply from PostgreSQL | 32 MB | The server process. See below |
| One text value | 2,000 characters, then shortened and marked | The browser |
| Time | 10 s by default, 30 s at most | The database |
| Time without any reply | The time limit plus 1 s | QLens, when the database is frozen and cannot stop the query itself |
| Queries at once | 5 for each database (`QUERY_MAX_CONCURRENT`) | The other 5 connections, which health checks and the schema need |
| Query text | 20,000 characters | The parser |

**Limiting rows does not limit memory.** `SELECT repeat('x', 600000000)` returns one row. The driver would collect 600 MB and then fail to build a string that long, in a place no `try/catch` reaches, which ends the process. `LimitedSocket` counts the bytes of each reply and closes the connection at 32 MB.

`truncationReason` says which limit was reached: `row_limit` or `size_limit`.

**Stopping early depends on the plan.** QLens reads through a cursor and stops after `maxRows + 1` rows, so `SELECT generate_series(1, 50000000)` (a set-returning function in the select list) or a 100-million-row cross join return in milliseconds. A set-returning function in `FROM`, as in `SELECT g FROM generate_series(1, 50000000) g`, is different: PostgreSQL computes the whole set into a temporary file before returning the first row, even with `LIMIT`. Measured here: 85,450 temporary pages (about 670 MB) written, 2.0 s inside PostgreSQL and 2.0 s through QLens; Docker Desktop's virtual disk on Windows made it about 6 s. The time limit still applies.

## Two kinds of duration

| Field | Measured by | Contains |
| --- | --- | --- |
| `applicationDurationMs` | QLens | From sending the query until the returned rows arrived: execution, network and driver |
| `databaseDurationMs` | The database | Execution only. Filled in for actual plans, `null` otherwise |

Neither database reports its execution time with an ordinary result. PostgreSQL gives it only for `EXPLAIN ANALYZE`, and MongoDB for `explain` with `executionStats`. So `databaseDurationMs` is `null` for `/query`, and filled in by `/explain` in `actual` mode: PostgreSQL's `Execution Time`, or MongoDB's `executionTimeMillis`. It is never estimated, because a guess would look like a measurement.

Measuring each step adds overhead, so the time in an actual plan is usually a little higher than the same query run normally.

For a truncated result, `applicationDurationMs` is **not** the cost of the complete query, because the database may have stopped early. It does not include validation, `BEGIN` or the cleanup. For a failed query it runs from the start until the error.

## API

Base address: `http://127.0.0.1:4000`. `:engine` is `postgres` or `mongodb`.

### `POST /api/databases/:engine/query`

| Field | Type | Default |
| --- | --- | --- |
| `query` | text: SQL, or a MongoDB command as JSON | required |
| `maxRows` | 1 to 1000 | 100 |
| `timeoutMs` | 100 to 30000 | 10000 |

PowerShell:

```powershell
$body = @{ query = "SELECT status, count(*) FROM orders GROUP BY status" } | ConvertTo-Json
Invoke-RestMethod -Method Post -ContentType application/json -Body $body `
  -Uri http://127.0.0.1:4000/api/databases/postgres/query
```

Response from PostgreSQL. MongoDB returns `documents` in place of `columns` and `rows`:

```json
{
  "queryId": "2a80eeb8-6c0e-4f0e-9d53-0d0c7c0b8a11",
  "engine": "postgres",
  "executedAt": "2026-12-21T15:36:27.114Z",
  "applicationDurationMs": 3.812,
  "databaseDurationMs": null,
  "rowCount": 2,
  "truncated": false,
  "truncationReason": null,
  "columns": [ { "name": "status", "type": "text" }, { "name": "count", "type": "int8" } ],
  "rows": [ [ "delivered", "9043" ], [ "pending", "56" ] ]
}
```

Values are text, exactly as PostgreSQL prints them. SQL `NULL` is `null`.

### `POST /api/databases/:engine/explain`

Returns the database's execution plan. [EXECUTION_PLANS.md](EXECUTION_PLANS.md) explains how to read it, and the shape of `plan`.

| Field | Type | Default |
| --- | --- | --- |
| `query` | the same text as for `/query` | required |
| `mode` | `estimated` (does not run the query) or `actual` (runs it) | `estimated` |
| `timeoutMs` | 100 to 30000 | 10000 |

| Database | `estimated` | `actual` |
| --- | --- | --- |
| PostgreSQL | `EXPLAIN (SETTINGS, FORMAT JSON)` | `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON)` |
| MongoDB | `explain`, verbosity `queryPlanner` | `explain`, verbosity `executionStats` |

The query passes the same validation and limits as `/query`, with two differences for PostgreSQL: only a `SELECT` (including `WITH ... SELECT`) can be explained, and the text must not start with `EXPLAIN`, because QLens adds it. An actual plan runs inside the same `READ ONLY` transaction with the same time limit. If the database reports an error, its position refers to the text you sent, not to the prefixed text.

For MongoDB, `countDocuments` is explained as the aggregation that the driver really sends for it.

```json
{
  "queryId": "...", "engine": "postgres", "executedAt": "...",
  "applicationDurationMs": 2.88, "databaseDurationMs": 0.513,
  "mode": "actual",
  "plan": { "engine": "postgres", "mode": "actual", "rootId": "1", "nodes": [ ... ], "summary": { ... }, "diagnostics": [ ... ], "raw": [ ... ] }
}
```

`plan.raw` is the database's output, unchanged. If QLens cannot read it, `plan` has a single node and a `PLAN_UNREADABLE` note, and `raw` still holds everything.

### `POST /api/databases/:engine/advise`

Explains the query like `/explain`, then applies the index advisor's rules. The default mode is `actual`, because measured counts are the best evidence. The response is the plan response plus `recommendations` and `notes`. [INDEX_ADVISOR.md](INDEX_ADVISOR.md) describes both, and the `/api/indexes` endpoints that create and drop indexes.

### `GET /api/databases/:engine/operations`

Statements, operators, stages, limits and examples. Settings shows them under "What each database accepts". It needs no database.

### `GET /api/databases/:engine/schema`

Tables or collections with fields, keys and indexes. Add `?counts=exact` to count rows. See [DATABASE_DESIGN.md](DATABASE_DESIGN.md).

### `GET /api/health`

| Path | Answers |
| --- | --- |
| `/api/health/live` | Is the server running? |
| `/api/health` | Can it reach both databases? |
| `/api/health/databases/:engine` | Can it reach this one? |

### Errors

```json
{
  "error": {
    "code": "QUERY_REJECTED",
    "message": "syntax error at or near \"orders\"",
    "database": { "code": "42601", "position": 24 },
    "execution": { "queryId": "...", "engine": "postgres", "executedAt": "...", "applicationDurationMs": 0.4, "databaseDurationMs": null },
    "requestId": "..."
  }
}
```

| HTTP | `code` | Meaning |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | A field is missing or wrong. `details` lists them |
| 400 | `INVALID_COMMAND` | The MongoDB command is not valid JSON, or not a known command |
| 400 | `EMPTY_QUERY`, `INVALID_QUERY` | There is no statement, or the text contains a null character |
| 422 | `UNSUPPORTED_OPERATION` | QLens refused it, for example a write |
| 422 | `MULTIPLE_STATEMENTS` | More than one SQL statement |
| 422 | `QUERY_REJECTED` | The SQL syntax is wrong, or the database refused the query. `database` holds its code, and for SQL often the position |
| 422 | `RESULT_TOO_LARGE` | One reply was over 32 MB |
| 429 | `TOO_MANY_QUERIES` | All 5 slots are in use |
| 503 | `DATABASE_UNAVAILABLE` | The database is stopped, restarting, or refused the login |
| 504 | `QUERY_TIMEOUT` | The time limit was reached |
| 500 | `INTERNAL_ERROR` | A bug in QLens. The log has the detail under `requestId` |

`execution` is present for every failed query, except when the request itself had the wrong shape.

## Logging

One JSON object per line:

```json
{"time":"2026-12-21T15:36:33.980Z","level":"warn","message":"Query failed","queryId":"e83659f4-...","engine":"postgres","applicationDurationMs":2730.391,"outcome":"error","errorCode":"RESULT_TOO_LARGE"}
```

- The page shows the first 8 characters of `queryId`, which finds the line in the log.
- **Query text is not logged**, because it can contain personal data.
- Secrets are removed in the logger itself, by field name and inside connection URLs, so no caller has to remember to do it.

## Known limits

- Closing the page does not stop a running query. It ends at its time limit.
- `$text`, `$near` and other operators that need a special index are not on the filter list.
- A field name that starts with `$` cannot be used in a filter.
- The parser follows PostgreSQL 17, the version in `docker-compose.yml`. Change both together.
