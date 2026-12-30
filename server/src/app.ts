import express, { type Express } from 'express';
import { errorHandler } from './middleware/error-handler.js';
import { notFound } from './middleware/not-found.js';
import { requestLogger } from './middleware/request-logger.js';
import { requireJson, requireLocalHost } from './middleware/security.js';
import { createDatabaseRouter } from './routes/database.routes.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createIndexRouter } from './routes/index.routes.js';
import { createBenchmarkRouter } from './routes/benchmark.routes.js';
import { createHistoryRouter, createSavedQueryRouter } from './routes/history.routes.js';
import { createMonitoringRouter } from './routes/monitoring.routes.js';
import type { MonitoringService } from './services/monitoring.service.js';
import type { HistoryService } from './services/history.service.js';
import type { BenchmarkService } from './services/benchmark.service.js';
import type { AdvisorService } from './services/advisor.service.js';
import type { HealthService } from './services/health.service.js';
import type { IndexManagementService } from './services/index-management.service.js';
import type { QueryService } from './services/query.service.js';
import type { SchemaService } from './services/schema.service.js';

export interface AppServices {
  healthService: HealthService;
  queryService: QueryService;
  schemaService: SchemaService;
  advisorService: AdvisorService;
  indexService: IndexManagementService;
  benchmarkService: BenchmarkService;
  historyService: HistoryService;
  monitoringService: MonitoringService;
}

/** Builds the app without opening a port, so tests can pass in fake services. */
export function createApp({ healthService, queryService, schemaService, advisorService, indexService, benchmarkService, historyService, monitoringService }: AppServices): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use(requestLogger);
  app.use(requireLocalHost);
  app.use(requireJson);
  app.use(express.json({ limit: '100kb' }));

  app.use('/api/health', createHealthRouter(healthService));
  app.use('/api/databases', createDatabaseRouter(queryService, schemaService, advisorService, historyService));
  app.use('/api/indexes', createIndexRouter(indexService));
  app.use('/api/benchmarks', createBenchmarkRouter(benchmarkService));
  app.use('/api/history', createHistoryRouter(historyService));
  app.use('/api/saved-queries', createSavedQueryRouter(historyService));
  app.use('/api/monitoring', createMonitoringRouter(monitoringService));

  // Order matters: these run only when no route above has answered.
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
