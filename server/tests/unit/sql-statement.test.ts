import { describe, expect, it } from 'vitest';
import { checkSqlStatement } from '../../src/validators/sql-statement.validator.js';

describe('accepted SQL', () => {
  it.each([
    ['SELECT', 'SELECT * FROM orders WHERE id = 1 ORDER BY id'],
    ['SELECT', 'SELECT city, count(*) FROM customers GROUP BY city HAVING count(*) > 5'],
    ['SELECT', 'SELECT 1 FROM orders o JOIN customers c ON c.id = o.customer_id'],
    ['SELECT', 'SELECT * FROM orders WHERE customer_id IN (SELECT id FROM customers)'],
    ['SELECT', 'WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 5) SELECT * FROM n'],
    ['SELECT', 'VALUES (1), (2)'],
    ['EXPLAIN', 'EXPLAIN ANALYZE SELECT 1'],
    ['SHOW', 'SHOW statement_timeout'],
    // Dangerous words that are only data, names or comments.
    ['SELECT', `SELECT 'DELETE FROM orders; DROP TABLE orders'`],
    ['SELECT', 'SELECT 1 AS "update" -- DROP TABLE orders'],
    ['SELECT', 'SELECT 1; -- one statement, then a comment'],
    ['SELECT', 'SELECT $$ ; DELETE FROM orders; $$'],
  ])('%s: %s', async (type, sql) => {
    await expect(checkSqlStatement(sql)).resolves.toBe(type);
  });
});

describe('refused SQL', () => {
  it.each([
    ['DELETE FROM orders', /^DELETE is not supported/],
    ['UPDATE orders SET id = 1', /^UPDATE is not supported/],
    ['INSERT INTO orders DEFAULT VALUES', /^INSERT is not supported/],
    ['DROP TABLE orders', /^DROP is not supported/],
    ['CREATE TABLE t AS SELECT 1', /^CREATE TABLE AS is not supported/],
    ['COPY orders TO STDOUT', /^COPY is not supported/],
    ['SET statement_timeout = 0', /is not supported/],
    ['COMMIT', /is not supported/],
    ['DO $$ BEGIN END $$', /^DO is not supported/],
    ['CALL something()', /^CALL is not supported/],
    ['WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d', /^DELETE is not allowed inside/],
    ['SELECT * FROM (WITH u AS (UPDATE orders SET id = 1 RETURNING *) SELECT * FROM u) x', /^UPDATE is not allowed inside/],
    ['EXPLAIN ANALYZE DELETE FROM orders', /^DELETE is not allowed inside/],
    ['/* SELECT */ dElEtE FROM orders', /^DELETE is not supported/],
    ['SELECT * INTO copy FROM orders', /SELECT INTO/],
    ['SELECT * FROM orders FOR UPDATE', /FOR UPDATE/],
    ['SELECT * FROM (SELECT * FROM orders FOR SHARE) o', /FOR SHARE/],
  ])('%s', async (sql, message) => {
    await expect(checkSqlStatement(sql)).rejects.toMatchObject({
      statusCode: 422,
      code: 'UNSUPPORTED_OPERATION',
      message: expect.stringMatching(message) as string,
    });
  });

  it('refuses several statements', async () => {
    await expect(checkSqlStatement('SELECT 1; DELETE FROM orders; SELECT 2')).rejects.toMatchObject({
      code: 'MULTIPLE_STATEMENTS',
      message: expect.stringContaining('contains 3') as string,
    });
  });

  it.each(['', '   ', ';', '-- only a comment', '/* only a comment */'])('refuses %j, which has no statement', async (sql) => {
    await expect(checkSqlStatement(sql)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('reports where a syntax error is, counting characters and not bytes', async () => {
    await expect(checkSqlStatement(`SELECT '🙂é' FORM x y`)).rejects.toMatchObject({
      code: 'QUERY_REJECTED',
      message: 'syntax error at or near "x"',
      database: { code: '42601', position: 18 },
    });
  });

  it('refuses a null character', async () => {
    await expect(checkSqlStatement('SELECT 1\0')).rejects.toMatchObject({ statusCode: 400 });
  });
});
