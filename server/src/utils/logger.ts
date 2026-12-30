type Level = 'info' | 'warn' | 'error';
type Fields = Record<string, unknown>;

const SECRET_NAME = /password|passwd|secret|token|authorization|credential/i;
const URL_CREDENTIALS = /(\w+:\/\/)[^/\s@]+@/g;

/**
 * Writes one JSON object per line, so that a tool can filter by any field. Secrets are
 * removed here, in one place, instead of trusting every caller to remember.
 */
function write(level: Level, message: string, fields: Fields = {}): void {
  // Vitest sets VITEST. Expected failures in tests would otherwise bury the results.
  if (process.env.VITEST) return;
  console[level](formatLogLine(level, message, fields));
}

export function formatLogLine(level: Level, message: string, fields: Fields): string {
  const entry = { time: new Date().toISOString(), level, message, ...fields };
  return JSON.stringify(entry, (key, value: unknown) => {
    if (SECRET_NAME.test(key)) return '[removed]';
    return typeof value === 'string' ? value.replace(URL_CREDENTIALS, '$1[removed]@') : value;
  });
}

export const logger = {
  info: (message: string, fields?: Fields) => write('info', message, fields),
  warn: (message: string, fields?: Fields) => write('warn', message, fields),
  error: (message: string, fields?: Fields) => write('error', message, fields),
};
