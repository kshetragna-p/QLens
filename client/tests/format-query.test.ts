import { describe, expect, it } from 'vitest';
import { formatQuery } from '../src/utils/format-query';

describe('formatting a query', () => {
  it('formats SQL with keywords in upper case, keeping identifiers and values', () => {
    const outcome = formatQuery('postgres', "select id, status from orders where customer_id = 42 and status = 'Paid' order by id");
    expect(outcome).toEqual({
      ok: true,
      text: "SELECT\n  id,\n  status\nFROM\n  orders\nWHERE\n  customer_id = 42\n  AND status = 'Paid'\nORDER BY\n  id",
    });
  });

  it('indents a MongoDB command', () => {
    expect(formatQuery('mongodb', '{"find":"orders","filter":{"customerId":42}}')).toEqual({
      ok: true,
      text: '{\n  "find": "orders",\n  "filter": {\n    "customerId": 42\n  }\n}',
    });
  });

  it('leaves what it cannot parse alone, and says why', () => {
    expect(formatQuery('mongodb', '{"find": ')).toMatchObject({ ok: false, message: expect.stringContaining('Not valid JSON') as string });
    expect(formatQuery('postgres', '   ')).toEqual({ ok: false, message: 'There is nothing to format.' });
  });
});
