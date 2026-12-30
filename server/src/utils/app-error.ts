import type { DatabaseErrorDetail, QueryExecution } from '../types/query.js';

/** An expected failure whose message is safe to show to the client. */
export class AppError extends Error {
  /** Set by QueryService, so that a failed query can be identified like a successful one. */
  execution?: QueryExecution;

  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'AppError';
  }
}

/**
 * The database understood the request and refused it. Unlike connection errors, the original
 * message is shown, because it describes the user's own query.
 */
export class QueryRejectedError extends AppError {
  constructor(
    message: string,
    readonly database: DatabaseErrorDetail,
  ) {
    super(422, 'QUERY_REJECTED', message);
  }
}

/** QLens itself refused the query, before the database saw it. */
export class UnsupportedQueryError extends AppError {
  constructor(message: string, code: 'UNSUPPORTED_OPERATION' | 'MULTIPLE_STATEMENTS' = 'UNSUPPORTED_OPERATION') {
    super(422, code, message);
  }
}

export class QueryTimeoutError extends AppError {
  constructor(timeoutMs: number) {
    super(504, 'QUERY_TIMEOUT', `The query was stopped after its time limit of ${timeoutMs} ms.`);
  }
}

export class ResultTooLargeError extends AppError {
  constructor() {
    super(422, 'RESULT_TOO_LARGE', 'The database sent too much data at once. Select fewer or shorter columns.');
  }
}

export class DatabaseUnavailableError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(503, 'DATABASE_UNAVAILABLE', message, options);
  }
}
