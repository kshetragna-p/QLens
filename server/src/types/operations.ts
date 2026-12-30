// The operations API contract. client/src/types/operations.ts mirrors this file.
import type { DatabaseEngine } from './engine.js';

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
