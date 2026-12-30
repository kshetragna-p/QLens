import { describe, expect, it } from 'vitest';
import { formatLogLine } from '../../src/utils/logger.js';

describe('formatLogLine', () => {
  it('writes one JSON object with the fields at the top level', () => {
    const line = formatLogLine('info', 'Query finished', { queryId: 'q1', rowCount: 3 });
    expect(line).not.toContain('\n');
    expect(JSON.parse(line)).toMatchObject({ level: 'info', message: 'Query finished', queryId: 'q1', rowCount: 3 });
  });

  it('removes secrets by field name, at any depth, and from URLs', () => {
    const line = formatLogLine('error', 'x', {
      password: 'hunter2',
      config: { POSTGRES_APP_PASSWORD: 'hunter2', apiToken: 'hunter2' },
      reason: 'cannot reach mongodb://qlens_app:hunter2@127.0.0.1:27018/qlens',
    });
    expect(line).not.toContain('hunter2');
    expect(line).toContain('mongodb://[removed]@127.0.0.1:27018');
  });
});
