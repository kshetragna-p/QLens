// Resets the Demo Lab and any index experiments, through the running QLens server:
// drops every index QLens created (with the same checks as the page) and deletes the
// Demo Lab's stored benchmarks. History, saved queries and the dataset are kept.
// Usage: npm run lab:reset   (needs npm start running)
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const base = `http://127.0.0.1:${process.env.SERVER_PORT ?? 4000}/api`;

async function call(method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(data?.error?.message ?? `HTTP ${response.status}`);
  return data;
}

try {
  await call('GET', '/health/live');
} catch {
  console.error(`The QLens server is not running at ${base}. Start it with npm start, then try again.`);
  process.exit(1);
}

let failed = false;
for (const engine of ['postgres', 'mongodb']) {
  let overview;
  try {
    overview = await call('GET', `/indexes/${engine}`);
  } catch (error) {
    console.log(`${engine}: skipped (${error.message})`);
    continue;
  }
  if (!overview.controlsEnabled && overview.controlsProblem) {
    console.log(`${engine}: skipped (${overview.controlsProblem})`);
    continue;
  }
  const ours = overview.indexes.filter((index) => index.createdByQLens);
  if (ours.length === 0) console.log(`${engine}: no QLens index to drop`);
  for (const index of ours) {
    try {
      const prepared = await call('POST', `/indexes/${engine}/prepare`, { action: 'drop', target: index.target, indexName: index.name });
      await call('POST', `/indexes/${engine}/apply`, { confirmationToken: prepared.confirmationToken });
      console.log(`${engine}: dropped ${index.name} on ${index.target}`);
    } catch (error) {
      failed = true;
      console.error(`${engine}: could not drop ${index.name}: ${error.message}`);
    }
  }
}

const { deleted } = await call('DELETE', '/benchmarks?tag=lab:');
console.log(`Demo Lab: deleted ${deleted} stored benchmark${deleted === 1 ? '' : 's'}. History and saved queries are kept.`);
process.exitCode = failed ? 1 : 0;
