import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import { createTestApp } from '../helpers/create-test-app.js';

const baseEnv = {
  POSTGRES_HOST: 'localhost', POSTGRES_PORT: '5433', POSTGRES_DB: 'qlens', POSTGRES_APP_USER: 'a', POSTGRES_APP_PASSWORD: 'b',
  MONGO_HOST: 'localhost', MONGO_PORT: '27018', MONGO_DB: 'qlens', MONGO_APP_USER: 'a', MONGO_APP_PASSWORD: 'b',
};

describe('requests addressed to another host', () => {
  it.each(['127.0.0.1:4000', 'localhost:5173', 'LOCALHOST', '[::1]:4000'])('answers %s', async (host) => {
    expect((await request(createTestApp()).get('/api/health/live').set('Host', host)).status).toBe(200);
  });

  it.each(['attacker.example', 'attacker.example:4000', '127.0.0.1.attacker.example', 'localhost.attacker.example:4000', '192.168.1.20:4000', '0.0.0.0:4000'])(
    'refuses %s with 403',
    async (host) => {
      const response = await request(createTestApp()).get('/api/health/live').set('Host', host);
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ error: { code: 'FORBIDDEN_HOST' } });
    },
  );
});

describe('requests that change something', () => {
  it('must be JSON, even with no body, so another website cannot send them', async () => {
    const app = createTestApp();
    expect((await request(app).post('/api/benchmarks/00000000-0000-4000-8000-000000000000/cancel')).status).toBe(415);
    expect((await request(app).post('/api/saved-queries').type('form').send({ name: 'x', engine: 'postgres', query: 'SELECT 1' })).status).toBe(415);
    // JSON with a charset is still JSON.
    expect((await request(app).post('/api/saved-queries').set('Content-Type', 'application/json; charset=utf-8').send('{}')).status).toBe(400);
  });

  it('may be a DELETE with no body, which browsers never send across sites without permission', async () => {
    expect((await request(createTestApp()).delete('/api/history')).status).toBe(200);
  });
});

describe('the address the server listens on', () => {
  it.each(['127.0.0.1', 'localhost', '::1'])('may be %s', (host) => {
    expect(parseEnv({ ...baseEnv, SERVER_HOST: host }).SERVER_HOST).toBe(host);
  });

  it.each(['0.0.0.0', '::', '192.168.1.20'])('may not be %s, a network interface', (host) => {
    expect(() => parseEnv({ ...baseEnv, SERVER_HOST: host })).toThrow(/SERVER_HOST/);
  });
});
