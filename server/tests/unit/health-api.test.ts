import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { HealthService } from '../../src/services/health.service.js';
import type { DatabaseHealth } from '../../src/types/health.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { down, fakeAdapter, up } from '../helpers/fake-adapter.js';

function appWith(postgres: DatabaseHealth, mongodb: DatabaseHealth) {
  const adapters = { postgres: fakeAdapter(postgres), mongodb: fakeAdapter(mongodb) };
  return createTestApp({ healthService: new HealthService(adapters) });
}

describe('GET /api/health', () => {
  it.each([
    ['ok', 200, up('postgres'), up('mongodb')],
    ['degraded', 503, up('postgres'), down('mongodb')],
    ['degraded', 503, down('postgres'), up('mongodb')],
    ['down', 503, down('postgres'), down('mongodb')],
  ])('reports %s with HTTP %i', async (status, httpStatus, postgres, mongodb) => {
    const response = await request(appWith(postgres, mongodb)).get('/api/health');
    expect(response.status).toBe(httpStatus);
    expect(response.body).toMatchObject({ status, databases: { postgres, mongodb } });
  });
});

describe('GET /api/health/live', () => {
  it('stays 200 when both databases are down', async () => {
    const app = appWith(down('postgres'), down('mongodb'));
    const response = await request(app).get('/api/health/live');
    expect(response.status).toBe(200);
  });
});

describe('GET /api/health/databases/:engine', () => {
  const app = appWith(up('postgres'), down('mongodb'));

  it('returns 200 for a reachable database', async () => {
    const response = await request(app).get('/api/health/databases/postgres');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ engine: 'postgres', status: 'up' });
  });

  it('returns 503 for an unreachable database', async () => {
    const response = await request(app).get('/api/health/databases/mongodb');
    expect(response.status).toBe(503);
  });

  it('returns 400 for an unknown engine', async () => {
    const response = await request(app).get('/api/health/databases/oracle');
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      error: { code: 'VALIDATION_ERROR', details: [{ path: 'engine' }] },
    });
  });
});
