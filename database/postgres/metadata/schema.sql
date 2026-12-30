-- QLens's own data. Resetting the demo dataset drops the "shop" schema and nothing here.
-- Every statement can run again without harm, because seeding runs this file each time.
--
-- The role that runs user queries has no rights on this schema, so a query typed in QLens
-- can neither read nor change it. The metadata user, which only the server uses, writes the
-- history, benchmarks, saved queries and monitoring samples.

CREATE SCHEMA IF NOT EXISTS qlens_meta;

-- Which dataset was loaded, and when.
CREATE TABLE IF NOT EXISTS qlens_meta.dataset_loads (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  size       text NOT NULL,
  seed       integer NOT NULL,
  orders     integer NOT NULL,
  loaded_at  timestamptz NOT NULL DEFAULT now()
);

-- Phase 2 created an empty placeholder table with this name and a different shape. Nothing
-- ever wrote to it, so it is replaced. The check on its old elapsed_ms column means a real
-- history table is never dropped by seeding again.
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM information_schema.columns
    WHERE table_schema = 'qlens_meta' AND table_name = 'query_history' AND column_name = 'elapsed_ms'
  ) THEN
    DROP TABLE qlens_meta.query_history;
  END IF;
END
$$;

-- Benchmarks QLens ran, finished or not, as the API returned them. The plan inside is kept
-- without the database's raw explain output, which comparisons do not need.
CREATE TABLE IF NOT EXISTS qlens_meta.benchmark_results (
  id           uuid PRIMARY KEY,
  engine       text NOT NULL CHECK (engine IN ('postgres', 'mongodb')),
  status       text NOT NULL CHECK (status IN ('done', 'failed', 'cancelled')),
  -- Groups the benchmarks of one Demo Lab experiment, for example lab:seq-vs-index:small:before.
  tag          text,
  document     jsonb NOT NULL,
  started_at   timestamptz NOT NULL,
  finished_at  timestamptz
);
CREATE INDEX IF NOT EXISTS benchmark_results_tag_idx ON qlens_meta.benchmark_results (tag, finished_at DESC);
CREATE INDEX IF NOT EXISTS benchmark_results_started_idx ON qlens_meta.benchmark_results (started_at DESC);

-- Every query run, explained, analyzed or benchmarked through QLens: what was measured, never
-- the rows it returned.
CREATE TABLE IF NOT EXISTS qlens_meta.query_history (
  id                       uuid PRIMARY KEY,
  engine                   text NOT NULL CHECK (engine IN ('postgres', 'mongodb')),
  action                   text NOT NULL CHECK (action IN ('run', 'explain', 'advise', 'benchmark')),
  mode                     text CHECK (mode IN ('estimated', 'actual')),
  query_text               text NOT NULL,
  executed_at              timestamptz NOT NULL,
  status                   text NOT NULL CHECK (status IN ('succeeded', 'failed', 'cancelled')),
  -- Each duration says what measured it. application: QLens's clock around the request.
  -- database: the time the database reported. A benchmark stores its median.
  duration_ms              double precision,
  duration_measurement     text CHECK (duration_measurement IN ('application', 'database')),
  database_duration_ms     double precision,
  row_count                bigint,
  truncated                boolean NOT NULL DEFAULT false,
  -- Numbers from the plan or the benchmark: planning time, buffers, documents examined and so on.
  metrics                  jsonb NOT NULL DEFAULT '{}',
  error_code               text,
  error_message            text,
  benchmark_id             uuid REFERENCES qlens_meta.benchmark_results (id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS query_history_executed_idx ON qlens_meta.query_history (executed_at DESC);
CREATE INDEX IF NOT EXISTS query_history_engine_idx ON qlens_meta.query_history (engine, executed_at DESC);

-- The plan of an explain or analysis, referenced by its history entry and deleted with it.
CREATE TABLE IF NOT EXISTS qlens_meta.plan_snapshots (
  history_id  uuid PRIMARY KEY REFERENCES qlens_meta.query_history (id) ON DELETE CASCADE,
  plan        jsonb NOT NULL
);

-- Queries the user chose to keep, by name.
CREATE TABLE IF NOT EXISTS qlens_meta.saved_queries (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  engine      text NOT NULL CHECK (engine IN ('postgres', 'mongodb')),
  query_text  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (engine, name)
);

-- Monitoring samples: the counters and gauges of one moment, so rates survive a restart.
-- The server deletes samples older than its retention.
CREATE TABLE IF NOT EXISTS qlens_meta.monitoring_samples (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  engine      text NOT NULL CHECK (engine IN ('postgres', 'mongodb')),
  sampled_at  timestamptz NOT NULL,
  sample      jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS monitoring_samples_engine_idx ON qlens_meta.monitoring_samples (engine, sampled_at DESC);

-- Every index created or dropped through the workbench, including attempts that failed.
-- QLens only drops an index that has a successful 'create' row here, so an index that was
-- there before, or was added by hand, cannot be removed from the page.
CREATE TABLE IF NOT EXISTS qlens_meta.index_changes (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  action         text NOT NULL CHECK (action IN ('create', 'drop')),
  index_name     text NOT NULL,
  table_name     text NOT NULL,
  columns        jsonb NOT NULL,
  command        text NOT NULL,
  succeeded      boolean NOT NULL,
  error_message  text,
  duration_ms    double precision,
  changed_at     timestamptz NOT NULL DEFAULT now()
);
