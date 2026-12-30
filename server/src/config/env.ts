import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);
const poolSize = z.coerce.number().int().min(1).max(100);
const milliseconds = z.coerce.number().int().min(100).max(60_000);
const text = z.string().min(1);

/** Zod parses strings into the types the app needs and drops variables it does not know. */
const envSchema = z.object({
  // QLens has no sign-in, so it must never listen on a network interface.
  SERVER_HOST: z
    .enum(['127.0.0.1', 'localhost', '::1'], { error: 'Must be 127.0.0.1, localhost or ::1: QLens has no sign-in, so it listens on this computer only' })
    .default('127.0.0.1'),
  SERVER_PORT: port.default(4000),

  POSTGRES_HOST: text,
  POSTGRES_PORT: port,
  POSTGRES_DB: text,
  POSTGRES_APP_USER: text,
  POSTGRES_APP_PASSWORD: text,
  POSTGRES_POOL_MAX: poolSize.default(10),
  // The index controls sign in as these. Without them the controls are off.
  POSTGRES_MAINT_USER: text.optional(),
  POSTGRES_MAINT_PASSWORD: text.optional(),
  // QLens's own records: history, benchmarks, saved queries, monitoring samples. Without
  // these they are kept in memory and lost when the server stops.
  POSTGRES_META_USER: text.optional(),
  POSTGRES_META_PASSWORD: text.optional(),

  MONGO_HOST: text,
  MONGO_PORT: port,
  MONGO_DB: text,
  MONGO_APP_USER: text,
  MONGO_APP_PASSWORD: text,
  MONGO_POOL_MAX: poolSize.default(10),
  MONGO_MAINT_USER: text.optional(),
  MONGO_MAINT_PASSWORD: text.optional(),

  /** User queries running at once, per database. Keep it below the pool sizes. */
  QUERY_MAX_CONCURRENT: z.coerce.number().int().min(1).max(100).default(5),
  HEALTH_TIMEOUT_MS: milliseconds.default(3000),
  SHUTDOWN_TIMEOUT_MS: milliseconds.default(10_000),
  /** Time between monitoring samples, while the Monitoring section is open. */
  MONITORING_INTERVAL_MS: z.coerce.number().int().min(2000).max(300_000).default(10_000),
});

export type Env = z.infer<typeof envSchema>;

const ENV_FILE = fileURLToPath(new URL('../../../.env', import.meta.url));

/** Validates configuration. Error messages name the variable but never print its value. */
export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`);
  throw new Error(
    `Invalid configuration. Copy .env.example to .env, then check:\n${problems.join('\n')}`,
  );
}

/** Loads the root .env file. Variables already set in the shell take precedence. */
export function loadEnv(): Env {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  return parseEnv(process.env);
}
