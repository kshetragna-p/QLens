import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { SchemaService } from '../../src/services/schema.service.js';
import { createTestApp } from '../helpers/create-test-app.js';

function setup() {
  const listTables = vi.fn(() => Promise.resolve([]));
  const listCollections = vi.fn(() => Promise.resolve([]));
  const schemaService = new SchemaService({ postgres: { listTables }, mongodb: { listCollections } });
  return { app: createTestApp({ schemaService }), listTables, listCollections };
}

describe('GET /api/databases/:engine/schema', () => {
  it('does not count rows unless asked', async () => {
    const { app, listTables } = setup();
    const response = await request(app).get('/api/databases/postgres/schema').expect(200);
    expect(response.body).toEqual({ engine: 'postgres', tables: [] });
    expect(listTables).toHaveBeenCalledWith(false);
  });

  it('counts rows when asked', async () => {
    const { app, listCollections } = setup();
    await request(app).get('/api/databases/mongodb/schema?counts=exact').expect(200);
    expect(listCollections).toHaveBeenCalledWith(true);
  });

  it('rejects any other value', async () => {
    const { app } = setup();
    await request(app).get('/api/databases/postgres/schema?counts=roughly').expect(400);
  });
});
