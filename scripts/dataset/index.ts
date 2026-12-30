// Manages the demo dataset. Run it through npm: db:seed, db:reset and db:inspect.
import { parseArguments, type Arguments } from './arguments.js';
import { loadDatasetConfig, type DatasetConfig } from './config.js';
import { openMongoDataset } from './mongodb/mongodb-dataset.js';
import { openPostgresDataset } from './postgres/postgres-dataset.js';
import { printReport } from './print-report.js';
import type { DatasetManager, Engine } from './types.js';
import { ensurePostgresDatabase } from './postgres/ensure-database.js';

function open(engine: Engine, config: DatasetConfig): Promise<DatasetManager> | DatasetManager {
  return engine === 'postgres' ? openPostgresDataset(config) : openMongoDataset(config);
}

async function run({ command, engines, request }: Arguments): Promise<void> {
  const config = loadDatasetConfig();

  for (const engine of engines) {
    // Seeding a database that does not exist yet, such as qlens_e2e for the browser check, creates it.
    if (engine === 'postgres' && command === 'seed' && (await ensurePostgresDatabase(config))) {
      console.log(`postgres: created the database ${config.POSTGRES_DB}`);
    }
    const dataset = await open(engine, config);
    try {
      if (command === 'reset') {
        await dataset.reset();
        console.log(`${engine}: demo dataset removed. QLens's own data was not touched.`);
        continue;
      }
      if (command === 'seed') {
        const { sizeName, size, seed } = request;
        console.log(`${engine}: loading ${sizeName}, ${size.orders.toLocaleString('en-US')} orders, seed ${seed}`);
        const startedAt = Date.now();
        await dataset.seed(request);
        console.log(`${engine}: loaded in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
        const maintenance = engine === 'postgres' ? config.POSTGRES_MAINT_USER : config.MONGO_MAINT_USER;
        if (!maintenance) {
          console.log(`${engine}: no maintenance user in .env, so the workbench cannot create indexes. See .env.example.`);
        }
      }
      if (command === 'inspect' && !printReport(engine, await dataset.inspect())) process.exitCode = 1;
    } finally {
      await dataset.close();
    }
  }
}

let parsed: Arguments | undefined;
try {
  parsed = parseArguments(process.argv.slice(2));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}

if (parsed) {
  try {
    await run(parsed);
  } catch (error) {
    // Node reports a refused "localhost" connection as an error with an empty message.
    const { message, code } = error as { message?: string; code?: string };
    console.error(`Failed: ${message || code || String(error)}`);
    console.error('If the databases are not running, start them with: npm run db:up');
    process.exitCode = 1;
  }
}
