import { AppError } from './app-error.js';

/**
 * Allows a fixed number of tasks at once and refuses the rest immediately.
 *
 * User queries get fewer slots than the pool has connections, so slow queries can never
 * use them all up and make the health check report a working database as down.
 */
export class ConcurrencyLimiter {
  private active = 0;

  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      throw new AppError(429, 'TOO_MANY_QUERIES', `${this.max} queries are already running. Try again shortly.`);
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
    }
  }
}
