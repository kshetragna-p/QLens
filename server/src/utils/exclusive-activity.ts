import { AppError } from './app-error.js';

/**
 * Work that must not overlap with other such work: a benchmark, whose timings any other
 * load would distort, and an index change, which would change the plan in the middle of a
 * benchmark. Both databases run on one computer and share its CPU and disk, so one lock
 * covers both.
 */
export class ExclusiveActivity {
  private current: string | null = null;

  /** Returns a function that releases the lock, or throws 409 naming what is running. */
  acquire(activity: string): () => void {
    if (this.current !== null) {
      throw new AppError(409, 'ACTIVITY_RUNNING', `${capitalize(this.current)} is running. Wait for it to finish, then try again.`);
    }
    this.current = activity;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.current = null;
    };
  }

  get running(): string | null {
    return this.current;
  }
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
