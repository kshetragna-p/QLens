import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const text = z.string().min(1);
const port = z.coerce.number().int().min(1).max(65535);

// Creating tables needs the administrator. Only these scripts sign in as one: the QLens
// server always uses the restricted application user.
const schema = z.object({
  POSTGRES_HOST: text,
  POSTGRES_PORT: port,
  POSTGRES_DB: text,
  POSTGRES_ADMIN_USER: text,
  POSTGRES_ADMIN_PASSWORD: text,
  POSTGRES_APP_USER: text,
  MONGO_HOST: text,
  MONGO_PORT: port,
  MONGO_DB: text,
  MONGO_ADMIN_USER: text,
  MONGO_ADMIN_PASSWORD: text,
  // The maintenance users that create and drop indexes from the workbench. Optional: without
  // them seeding still works, and the index controls stay switched off.
  POSTGRES_MAINT_USER: text.optional(),
  POSTGRES_MAINT_PASSWORD: text.optional(),
  MONGO_MAINT_USER: text.optional(),
  MONGO_MAINT_PASSWORD: text.optional(),
  // The server's metadata writer: history, benchmarks, saved queries, monitoring samples.
  // Optional: without it the server keeps them in memory only.
  POSTGRES_META_USER: text.optional(),
  POSTGRES_META_PASSWORD: text.optional(),
  // Granted read access to server and index statistics, for the Monitoring section.
  MONGO_APP_USER: text.optional(),
});

export type DatasetConfig = z.infer<typeof schema>;

const ENV_FILE = fileURLToPath(new URL('../../.env', import.meta.url));

export function loadDatasetConfig(): DatasetConfig {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const result = schema.safeParse(process.env);
  if (result.success) return result.data;

  const names = result.error.issues.map((issue) => issue.path.join('.')).join(', ');
  throw new Error(`Missing or invalid in .env: ${names}. Compare it with .env.example.`);
}
