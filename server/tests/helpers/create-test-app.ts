import { createApp, type AppServices } from '../../src/app.js';
import { AdvisorService } from '../../src/services/advisor.service.js';
import { HealthService } from '../../src/services/health.service.js';
import { IndexManagementService } from '../../src/services/index-management.service.js';
import { BenchmarkService } from '../../src/services/benchmark.service.js';
import { HistoryService } from '../../src/services/history.service.js';
import { MonitoringService } from '../../src/services/monitoring.service.js';
import { MemoryMetadataStore } from '../../src/metadata/memory-metadata-store.js';
import { ExclusiveActivity } from '../../src/utils/exclusive-activity.js';
import { QueryService } from '../../src/services/query.service.js';
import { SchemaService } from '../../src/services/schema.service.js';
import { fakeAdapter, up } from './fake-adapter.js';

const unexpected = () => Promise.reject(new Error('This test did not expect a database call'));

/** The real app and services. Pass only the services a test cares about. */
export function createTestApp(services: Partial<AppServices> = {}) {
  const queryService =
    services.queryService ??
    new QueryService({
      postgres: { runQuery: unexpected },
      mongodb: { runCommand: unexpected },
    });
  const schemaService =
    services.schemaService ??
    new SchemaService({
      postgres: { listTables: unexpected },
      mongodb: { listCollections: unexpected },
    });
  return createApp({
    healthService: new HealthService({
      postgres: fakeAdapter(up('postgres')),
      mongodb: fakeAdapter(up('mongodb')),
    }),
    queryService,
    schemaService,
    advisorService: new AdvisorService(queryService, schemaService),
    indexService: new IndexManagementService({}, schemaService),
    benchmarkService: new BenchmarkService(
      { postgres: { runQuery: unexpected, measure: unexpected, checkHealth: unexpected }, mongodb: { runCommand: unexpected, explain: unexpected, checkHealth: unexpected } },
      queryService,
      schemaService,
      new ExclusiveActivity(),
    ),
    historyService: new HistoryService(new MemoryMetadataStore()),
    monitoringService: new MonitoringService({ postgres: unexpected, mongodb: unexpected }, new MemoryMetadataStore(), new ExclusiveActivity()),
    ...services,
  });
}
