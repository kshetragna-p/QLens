import pg from 'pg';
import type { ConnectionProblem } from '../../types/health.js';
import {
  AppError,
  DatabaseUnavailableError,
  QueryRejectedError,
  QueryTimeoutError,
  ResultTooLargeError,
} from '../../utils/app-error.js';
import { describeNetworkError } from '../connection-problem.js';
import { ResponseTooLargeError } from './limited-socket.js';

// SQLSTATE codes: https://www.postgresql.org/docs/17/errcodes-appendix.html
const QUERY_CANCELED = '57014';
const READ_ONLY_TRANSACTION = '25006';
const INSUFFICIENT_PRIVILEGE = '42501';

const CONNECTION_PROBLEMS: Record<string, string> = {
  '28P01': 'PostgreSQL rejected the user name or password.',
  '28000': 'PostgreSQL does not allow this user to sign in.',
  '3D000': 'The configured database does not exist.',
  '53300': 'PostgreSQL has no free connection slots.',
  '57P01': 'PostgreSQL is shutting down.',
  '57P03': 'PostgreSQL is still starting up.',
};

/** Explains why a health check failed. */
export function describePostgresError(error: unknown): ConnectionProblem {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string') {
    const message = CONNECTION_PROBLEMS[code];
    if (message) return { code, message };
    if (code === INSUFFICIENT_PRIVILEGE) {
      return { code, message: 'This user is not allowed to connect to the database.' };
    }
  }
  return describeNetworkError(error);
}

/** Sorts a failure into: the query is wrong, it took too long, or the database is away. */
export function toQueryError(error: unknown, timeoutMs: number): unknown {
  if (error instanceof AppError) return error;
  if (error instanceof ResponseTooLargeError) return new ResultTooLargeError();

  if (error instanceof pg.DatabaseError && error.code) {
    if (error.code === QUERY_CANCELED) return new QueryTimeoutError(timeoutMs);

    const connectionProblem = CONNECTION_PROBLEMS[error.code];
    if (connectionProblem) return new DatabaseUnavailableError(connectionProblem, { cause: error });

    const hint = hintFor(error);
    return new QueryRejectedError(error.message, {
      code: error.code,
      ...(error.position && { position: Number(error.position) }),
      ...(hint && { hint }),
    });
  }

  const problem = describeNetworkError(error);
  if (problem.code !== 'UNKNOWN') return new DatabaseUnavailableError(problem.message, { cause: error });
  return error;
}

function hintFor(error: pg.DatabaseError): string | undefined {
  if (error.code === READ_ONLY_TRANSACTION || error.code === INSUFFICIENT_PRIVILEGE) {
    return 'QLens runs queries with read-only access.';
  }
  return error.hint;
}
