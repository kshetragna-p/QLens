import { QUERY_LIMITS } from '../config/query-rules.js';
import type { TruncationReason } from '../types/query.js';

/** Collects rows or documents until the row limit or the size limit is reached. */
export class BoundedResult<T> {
  readonly items: T[] = [];
  truncationReason: TruncationReason | null = null;
  private bytes = 0;

  constructor(private readonly maxRows: number) {}

  /** Returns false once the result is full, which tells the caller to stop reading. */
  add(item: T): boolean {
    if (this.items.length === this.maxRows) return this.stop('row_limit');

    this.bytes += Buffer.byteLength(JSON.stringify(item));
    if (this.bytes > QUERY_LIMITS.maxResultBytes) return this.stop('size_limit');

    this.items.push(item);
    return true;
  }

  get truncated(): boolean {
    return this.truncationReason !== null;
  }

  private stop(reason: TruncationReason): false {
    this.truncationReason = reason;
    return false;
  }
}
