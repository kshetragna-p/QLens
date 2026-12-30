import type { DatabaseEngine } from '../types/engine';
import type { MonitoringReport } from '../types/monitoring';
import { send } from './databases';

export type MonitoringWindow = '15m' | '1h' | '6h' | '24h';

export function fetchMonitoring(engine: DatabaseEngine, window: MonitoringWindow, signal?: AbortSignal): Promise<MonitoringReport> {
  return send<MonitoringReport>(`/api/monitoring/${engine}?window=${window}`, signal ? { signal } : {});
}
