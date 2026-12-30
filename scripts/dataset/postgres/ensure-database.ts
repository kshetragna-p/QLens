import pg from 'pg';
import type { DatasetConfig } from '../config.js';

/** Creates POSTGRES_DB if it does not exist. Returns whether it had to. */
export async function ensurePostgresDatabase(config: DatasetConfig): Promise<boolean> {
  const client = new pg.Client({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    database: 'postgres',
    user: config.POSTGRES_ADMIN_USER,
    password: config.POSTGRES_ADMIN_PASSWORD,
  });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [config.POSTGRES_DB]);
    if (rowCount) return false;
    await client.query(`CREATE DATABASE ${pg.escapeIdentifier(config.POSTGRES_DB)}`);
    return true;
  } finally {
    await client.end();
  }
}
