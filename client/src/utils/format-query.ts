import { format } from 'sql-formatter';
import type { DatabaseEngine } from '../types/engine';

export type FormatOutcome = { ok: true; text: string } | { ok: false; message: string };

/**
 * Reformats a query without changing what it means: SQL with keywords in upper case, a MongoDB
 * command as indented JSON. A query that cannot be parsed is left alone, with the reason.
 */
export function formatQuery(engine: DatabaseEngine, text: string): FormatOutcome {
  if (text.trim() === '') return { ok: false, message: 'There is nothing to format.' };
  if (engine === 'mongodb') {
    try {
      return { ok: true, text: JSON.stringify(JSON.parse(text), null, 2) };
    } catch (error) {
      return { ok: false, message: `Not valid JSON: ${(error as Error).message}` };
    }
  }
  try {
    return { ok: true, text: format(text, { language: 'postgresql', keywordCase: 'upper', tabWidth: 2, linesBetweenQueries: 1 }) };
  } catch (error) {
    return { ok: false, message: `Could not format this SQL: ${(error as Error).message.split('\n')[0] ?? ''}` };
  }
}
