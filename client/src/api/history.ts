import type { DatabaseEngine } from '../types/engine';
import type { HistoryAction, HistoryEntry, HistoryPage, HistoryStatus, SavedQuery } from '../types/history';
import type { PlanResult } from '../types/plan';
import { post, send } from './databases';

export interface HistoryQuery {
  engine?: DatabaseEngine;
  action?: HistoryAction;
  status?: HistoryStatus;
  search?: string;
  limit?: number;
  offset?: number;
}

export function fetchHistory(options: HistoryQuery = {}, signal?: AbortSignal): Promise<HistoryPage> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const query = params.size > 0 ? `?${params.toString()}` : '';
  return send<HistoryPage>(`/api/history${query}`, signal ? { signal } : {});
}

export function fetchHistoryPlan(id: string): Promise<PlanResult> {
  return send<PlanResult>(`/api/history/${id}/plan`);
}

export async function deleteHistoryEntry(id: string): Promise<void> {
  await remove(`/api/history/${id}`);
}

/** Deletes every entry, or every entry of one database. Returns how many. */
export async function clearHistory(engine?: DatabaseEngine): Promise<number> {
  const { deleted } = await send<{ deleted: number }>(`/api/history${engine ? `?engine=${engine}` : ''}`, { method: 'DELETE' });
  return deleted;
}

export function fetchSavedQueries(engine?: DatabaseEngine): Promise<SavedQuery[]> {
  return send<SavedQuery[]>(`/api/saved-queries${engine ? `?engine=${engine}` : ''}`);
}

export function saveQuery(request: { name: string; engine: DatabaseEngine; query: string }): Promise<SavedQuery> {
  return post<SavedQuery>('/api/saved-queries', request);
}

export async function deleteSavedQuery(id: number): Promise<void> {
  await remove(`/api/saved-queries/${id}`);
}

export type { HistoryEntry };

/** DELETE requests answer 204 with no body, which send() cannot parse. */
async function remove(url: string): Promise<void> {
  const response = await fetch(url, { method: 'DELETE' }).catch(() => null);
  if (!response) throw new Error('The QLens server is not responding. Start it with npm run dev.');
  if (response.status === 204) return;
  const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  throw new Error(body?.error?.message ?? `The server answered ${response.status}.`);
}
