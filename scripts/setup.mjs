// First-time setup helper: creates .env from .env.example if it does not exist yet.
// Usage: npm run setup (which then starts the databases and loads the demo dataset).
import { copyFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const env = fileURLToPath(new URL('.env', root));
const example = fileURLToPath(new URL('.env.example', root));

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`QLens needs Node.js 22.13 or newer. This is ${process.versions.node}.`);
  process.exit(1);
}

if (existsSync(env)) {
  console.log('.env already exists: kept as it is.');
} else {
  copyFileSync(example, env);
  console.log('Created .env from .env.example. Its passwords are for this computer only.');
}
