import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';

const valid = {
  POSTGRES_HOST: '127.0.0.1',
  POSTGRES_PORT: '5433',
  POSTGRES_DB: 'qlens',
  POSTGRES_APP_USER: 'app',
  POSTGRES_APP_PASSWORD: 'pg-secret',
  MONGO_HOST: '127.0.0.1',
  MONGO_PORT: '27018',
  MONGO_DB: 'qlens',
  MONGO_APP_USER: 'app',
  MONGO_APP_PASSWORD: 'mongo-secret',
};

describe('parseEnv', () => {
  it('converts numbers and fills in defaults', () => {
    const env = parseEnv(valid);
    expect(env.POSTGRES_PORT).toBe(5433);
    expect(env.SERVER_HOST).toBe('127.0.0.1');
    expect(env.HEALTH_TIMEOUT_MS).toBe(3000);
  });

  it('reports every problem at once, by variable name', () => {
    const source = { ...valid, POSTGRES_PORT: 'abc', MONGO_DB: undefined };
    expect(() => parseEnv(source)).toThrow(/POSTGRES_PORT[\s\S]*MONGO_DB/);
  });

  it('rejects a port outside the valid range', () => {
    expect(() => parseEnv({ ...valid, SERVER_PORT: '70000' })).toThrow(/SERVER_PORT/);
  });

  it('does not print configured values in the error', () => {
    try {
      parseEnv({ ...valid, POSTGRES_PORT: 'typo-value' });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toMatch(/pg-secret|mongo-secret|typo-value/);
    }
  });
});
