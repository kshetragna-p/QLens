// Asks the running server for its health report and prints it.
// Exits with 0 only if both databases are reachable. Usage: npm run check:health
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const url = `http://${process.env.SERVER_HOST ?? '127.0.0.1'}:${process.env.SERVER_PORT ?? 4000}/api/health`;

try {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const report = await response.json();

  console.log(`QLens server: running (HTTP ${response.status}, status "${report.status}")`);
  for (const [engine, health] of Object.entries(report.databases)) {
    const detail =
      health.status === 'up'
        ? `version ${health.version}, ${health.latencyMs.toFixed(1)} ms`
        : `${health.error.code}: ${health.error.message}`;
    console.log(`${engine}: ${health.status}, ${detail}`);
  }
  process.exitCode = report.status === 'ok' ? 0 : 1;
} catch (error) {
  console.error(`QLens server: not reachable at ${url} (${error.message})`);
  process.exitCode = 1;
}
