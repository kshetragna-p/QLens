import { hasSqlDetails, parse } from 'libpg-query';
import { SQL_STATEMENTS } from '../config/query-rules.js';
import { AppError, QueryRejectedError, UnsupportedQueryError } from '../utils/app-error.js';

const SYNTAX_ERROR = '42601';
const SUPPORTED = 'QLens runs SELECT, WITH ... SELECT, EXPLAIN and SHOW.';

/**
 * Checks that the text is one read-only statement and returns its type.
 *
 * The text is parsed by PostgreSQL's own parser, compiled to WebAssembly. Searching for
 * words such as DELETE would reject SELECT 'DELETE' and miss a DELETE inside a CTE.
 *
 * This gives clear messages early. It is not what keeps the data safe: the role, the
 * read-only transaction and the time limit do that, even if this check were wrong.
 */
export async function checkSqlStatement(sql: string): Promise<string> {
  const statements = await parseStatements(sql);

  if (statements.length === 0) throw new AppError(400, 'EMPTY_QUERY', 'The query contains no statement.');
  if (statements.length > 1) {
    throw new UnsupportedQueryError(
      `Run one statement at a time. This text contains ${statements.length}.`,
      'MULTIPLE_STATEMENTS',
    );
  }

  // A statement is an object with one key, its type: { SelectStmt: { ... } }.
  const [entry] = Object.entries(statements[0] as Record<string, unknown>);
  const [type, statement] = entry ?? ['Unknown', {}];
  const name = SQL_STATEMENTS[type];
  if (!name) throw new UnsupportedQueryError(`${describeType(type)} is not supported. ${SUPPORTED}`);

  rejectNestedWrites(statement);
  return name;
}

async function parseStatements(sql: string): Promise<object[]> {
  // The parser refuses empty text with an error of its own, which has no details.
  if (sql.trim() === '') return [];
  if (sql.includes('\0')) throw new AppError(400, 'INVALID_QUERY', 'The query contains a null character.');
  try {
    const { stmts = [] } = (await parse(sql)) as { stmts?: { stmt?: object }[] };
    return stmts.map(({ stmt = {} }) => stmt);
  } catch (error) {
    if (!hasSqlDetails(error)) throw error;
    // The parser counts from 0. PostgreSQL's own error messages count from 1.
    throw new QueryRejectedError(error.message, {
      code: SYNTAX_ERROR,
      position: error.sqlDetails.cursorPosition + 1,
    });
  }
}

/** Walks the whole syntax tree, because a write can hide in a CTE or under EXPLAIN. */
function rejectNestedWrites(node: unknown): void {
  if (typeof node !== 'object' || node === null) return;

  for (const [key, child] of Object.entries(node)) {
    // Objects under a key such as "DeleteStmt" are statements. Only SELECT may be nested.
    if (key.endsWith('Stmt') && key !== 'SelectStmt') {
      throw new UnsupportedQueryError(`${describeType(key)} is not allowed inside a query. ${SUPPORTED}`);
    }
    if (key === 'intoClause') {
      throw new UnsupportedQueryError('SELECT INTO creates a table, so it is not supported.');
    }
    if (key === 'lockingClause') {
      throw new UnsupportedQueryError('FOR UPDATE and FOR SHARE lock rows for writing, so they are not supported.');
    }
    rejectNestedWrites(child);
  }
}

/** "DeleteStmt" becomes "DELETE", "CreateTableAsStmt" becomes "CREATE TABLE AS". */
function describeType(type: string): string {
  return type.replace(/Stmt$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase();
}
