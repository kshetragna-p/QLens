// Mirrors server/src/types/operations.ts. Change both together.
import type { DatabaseEngine } from './engine';

export interface SupportedOperations {
  engine: DatabaseEngine;
  /** One line per group, for example "Statements" or "Pipeline stages". */
  allowed: { title: string; names: readonly string[] }[];
  rejected: { title: string; names: readonly string[] }[];
  examples: { title: string; query: string }[];
  limits: {
    maxRows: { default: number; max: number };
    timeoutMs: { default: number; max: number };
    maxQueryLength: number;
    maxResultBytes: number;
    maxValueLength: number;
  };
}
