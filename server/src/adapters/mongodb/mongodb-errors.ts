import { BSON, MongoAPIError, MongoServerError } from 'mongodb';
import type { ConnectionProblem } from '../../types/health.js';
import {
  AppError,
  DatabaseUnavailableError,
  QueryRejectedError,
  QueryTimeoutError,
} from '../../utils/app-error.js';
import { describeNetworkError } from '../connection-problem.js';

// https://www.mongodb.com/docs/manual/reference/error-codes/
const UNAUTHORIZED = 13;
const MAX_TIME_EXPIRED = 50;

const CONNECTION_PROBLEMS: Record<number, string> = {
  18: 'MongoDB rejected the user name or password.',
  91: 'MongoDB is shutting down.',
};

/** The connection went away while it was in use. The driver files these under wrong usage. */
const CONNECTION_LOST = ['MongoTopologyClosedError', 'MongoNotConnectedError', 'MongoClientClosedError'];

/** Explains why a health check failed. */
export function describeMongoError(error: unknown): ConnectionProblem {
  if (error instanceof MongoServerError && typeof error.code === 'number') {
    const code = String(error.code);
    const message = CONNECTION_PROBLEMS[error.code];
    if (message) return { code, message };
    if (error.code === UNAUTHORIZED) {
      return { code, message: 'MongoDB does not allow this user to run the check.' };
    }
  }
  return describeNetworkError(error);
}

/** Sorts a failure into: the query is wrong, it took too long, or the database is away. */
export function toQueryError(error: unknown, timeoutMs: number): unknown {
  if (error instanceof AppError) return error;

  if (error instanceof MongoServerError && typeof error.code === 'number') {
    if (error.code === MAX_TIME_EXPIRED) return new QueryTimeoutError(timeoutMs);

    const connectionProblem = CONNECTION_PROBLEMS[error.code];
    if (connectionProblem) return new DatabaseUnavailableError(connectionProblem, { cause: error });

    return new QueryRejectedError(error.message, {
      code: String(error.codeName ?? error.code),
      ...(error.code === UNAUTHORIZED && { hint: 'QLens runs queries with read-only access.' }),
    });
  }

  const problem = describeNetworkError(error);
  if (problem.code !== 'UNKNOWN') return new DatabaseUnavailableError(problem.message, { cause: error });

  if (error instanceof Error && CONNECTION_LOST.includes(error.name)) {
    return new DatabaseUnavailableError('The connection to MongoDB was lost.', { cause: error });
  }

  // The driver checks some options and values itself, before anything is sent.
  if (error instanceof MongoAPIError || error instanceof BSON.BSONError) return new QueryRejectedError(error.message, { code: error.name });
  return error;
}
