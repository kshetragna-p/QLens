import { MongoDbAdapter } from './adapters/mongodb/mongodb-adapter.js';
import { PostgresAdapter } from './adapters/postgres/postgres-adapter.js';
import { createApp } from './app.js';
import { loadEnv, type Env } from './config/env.js';
import { PostgresMaintenance } from './maintenance/postgres-maintenance.js';
import { MongoMaintenance } from './maintenance/mongodb-maintenance.js';
import type { IndexMaintenance } from './maintenance/index-maintenance.js';
import { AdvisorService } from './services/advisor.service.js';
import { HealthService } from './services/health.service.js';
import { HistoryService } from './services/history.service.js';
import { MemoryMetadataStore } from './metadata/memory-metadata-store.js';
import type { MetadataStore } from './metadata/metadata-store.js';
import { PostgresMetadataStore } from './metadata/postgres-metadata-store.js';
import { collectMongo } from './monitoring/mongodb-monitor.js';
import { collectPostgres } from './monitoring/postgres-monitor.js';
import { MONITORING_DEFAULTS, MonitoringService } from './services/monitoring.service.js';
import { IndexManagementService } from './services/index-management.service.js';
import { BenchmarkService } from './services/benchmark.service.js';
import { ExclusiveActivity } from './utils/exclusive-activity.js';
import { QueryService } from './services/query.service.js';
import { SchemaService } from './services/schema.service.js';
import { logger } from './utils/logger.js';
import { createShutdown } from './utils/shutdown.js';

/** Composition root: the one place that decides which concrete classes are used. */
function start(env: Env): void {
  const postgres = new PostgresAdapter({
    host: env.POSTGRES_HOST,
    port: env.POSTGRES_PORT,
    database: env.POSTGRES_DB,
    user: env.POSTGRES_APP_USER,
    password: env.POSTGRES_APP_PASSWORD,
    poolMax: env.POSTGRES_POOL_MAX,
    timeoutMs: env.HEALTH_TIMEOUT_MS,
  });
  const mongodb = new MongoDbAdapter({
    host: env.MONGO_HOST,
    port: env.MONGO_PORT,
    database: env.MONGO_DB,
    user: env.MONGO_APP_USER,
    password: env.MONGO_APP_PASSWORD,
    poolMax: env.MONGO_POOL_MAX,
    timeoutMs: env.HEALTH_TIMEOUT_MS,
  });

  // Separate connections with their own users, for index changes only. User queries never
  // run on them, and they never run anything but commands QLens generated.
  const maintenance: { postgres?: IndexMaintenance; mongodb?: IndexMaintenance } = {};
  if (env.POSTGRES_MAINT_USER && env.POSTGRES_MAINT_PASSWORD) {
    maintenance.postgres = new PostgresMaintenance({
      host: env.POSTGRES_HOST,
      port: env.POSTGRES_PORT,
      database: env.POSTGRES_DB,
      user: env.POSTGRES_MAINT_USER,
      password: env.POSTGRES_MAINT_PASSWORD,
      timeoutMs: env.HEALTH_TIMEOUT_MS,
    });
  }
  if (env.MONGO_MAINT_USER && env.MONGO_MAINT_PASSWORD) {
    maintenance.mongodb = new MongoMaintenance({
      host: env.MONGO_HOST,
      port: env.MONGO_PORT,
      database: env.MONGO_DB,
      user: env.MONGO_MAINT_USER,
      password: env.MONGO_MAINT_PASSWORD,
      timeoutMs: env.HEALTH_TIMEOUT_MS,
    });
  }

  // QLens's own records go to qlens_meta as the metadata user, or stay in memory without one.
  const store: MetadataStore =
    env.POSTGRES_META_USER && env.POSTGRES_META_PASSWORD
      ? new PostgresMetadataStore({
          host: env.POSTGRES_HOST,
          port: env.POSTGRES_PORT,
          database: env.POSTGRES_DB,
          user: env.POSTGRES_META_USER,
          password: env.POSTGRES_META_PASSWORD,
          timeoutMs: env.HEALTH_TIMEOUT_MS,
        })
      : new MemoryMetadataStore();
  logger.info('Query history and benchmarks', { storage: store.kind === 'postgres' ? 'qlens_meta in PostgreSQL' : 'memory only' });

  const adapters = { postgres, mongodb };
  const healthService = new HealthService(adapters);
  const queryService = new QueryService(adapters, env.QUERY_MAX_CONCURRENT);
  const schemaService = new SchemaService(adapters);
  // Benchmarks and index changes never overlap.
  const activity = new ExclusiveActivity();
  const historyService = new HistoryService(store);
  const monitoringService = new MonitoringService(
    {
      postgres: () => postgres.readStatistics((client) => collectPostgres(client), 5000),
      mongodb: () => mongodb.withDatabase((db) => collectMongo(db), 5000),
    },
    store,
    activity,
    { ...MONITORING_DEFAULTS, intervalMs: env.MONITORING_INTERVAL_MS },
  );
  const app = createApp({
    healthService,
    queryService,
    schemaService,
    advisorService: new AdvisorService(queryService, schemaService),
    indexService: new IndexManagementService(maintenance, schemaService, Date.now, activity),
    benchmarkService: new BenchmarkService(adapters, queryService, schemaService, activity, store, historyService),
    historyService,
    monitoringService,
  });
  const server = app.listen(env.SERVER_PORT, env.SERVER_HOST);

  server.once('listening', () => {
    logger.info(`Server listening on http://${env.SERVER_HOST}:${env.SERVER_PORT}`);
    // The server starts even if a database is down, so that it can report the problem.
    void healthService.checkAll().then(({ databases }) => {
      logger.info('Database status', {
        postgres: databases.postgres.status,
        mongodb: databases.mongodb.status,
      });
    });
  });

  server.once('error', (error: NodeJS.ErrnoException) => {
    const reason =
      error.code === 'EADDRINUSE'
        ? `Port ${env.SERVER_PORT} is already in use. Change SERVER_PORT in .env.`
        : error.message;
    logger.error('Server could not start', { reason });
    process.exit(1);
  });

  const shutdown = createShutdown({
    server,
    adapters: [{ close: () => Promise.resolve(monitoringService.close()) }, postgres, mongodb, ...Object.values(maintenance), store],
    timeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  });
  process.on('SIGINT', (signal) => void shutdown(signal));
  process.on('SIGTERM', (signal) => void shutdown(signal));
}

try {
  start(loadEnv());
} catch (error) {
  logger.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
