import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { HealthService } from '../../src/services/health.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { fakeAdapter, up } from '../helpers/fake-adapter.js';

const postgres = fakeAdapter(up('postgres'));
const mongodb = fakeAdapter(up('mongodb'));
const app = createTestApp({ healthService: new HealthService({ postgres, mongodb }) });

describe('centralised error handling', () => {
  it('returns JSON for an unknown route', async () => {
    const response = await request(app).get('/api/nope');
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ error: { code: 'ROUTE_NOT_FOUND' } });
  });

  it('returns 400, not 500, for a malformed URL', async () => {
    const response = await request(app).get('/api/health/databases/%E0%A4%A');
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: { code: 'BAD_REQUEST' } });
  });

  it('hides the detail of an unexpected error and returns the logged request ID', async () => {
    const broken = { ...postgres, checkHealth: () => Promise.reject(new Error('password=hunter2')) };
    const brokenApp = createTestApp({ healthService: new HealthService({ postgres: broken, mongodb }) });

    const response = await request(brokenApp).get('/api/health');
    expect(response.status).toBe(500);
    expect(response.text).not.toContain('hunter2');
    expect(response.body).toMatchObject({
      error: { code: 'INTERNAL_ERROR', requestId: response.headers['x-request-id'] },
    });
  });
});
