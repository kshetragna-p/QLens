import { Socket } from 'node:net';

const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

type WriteCallback = (error?: Error | null) => void;

export class ResponseTooLargeError extends Error {
  readonly code = 'ERR_RESPONSE_TOO_LARGE';
}

/**
 * A network socket that gives up when one reply from the database is too large.
 *
 * Limiting rows does not limit memory: SELECT repeat('x', 600000000) is one row. The driver
 * would collect it all and then fail to build a string longer than Node.js allows, outside
 * any try/catch, which ends the whole server process. Counting bytes as they arrive stops
 * the reply long before that.
 */
export class LimitedSocket extends Socket {
  private received = 0;

  constructor() {
    super();
    this.on('data', (chunk: Buffer) => {
      this.received += chunk.length;
      if (this.received > MAX_RESPONSE_BYTES) {
        this.destroy(new ResponseTooLargeError('The reply from PostgreSQL is too large'));
      }
    });
  }

  // Each request starts a new count, so a connection can be used for any number of queries.
  override write(chunk: Uint8Array | string, callback?: WriteCallback): boolean;
  override write(chunk: Uint8Array | string, encoding?: BufferEncoding, callback?: WriteCallback): boolean;
  override write(...args: unknown[]): boolean {
    this.received = 0;
    return super.write(...(args as Parameters<Socket['write']>));
  }
}
