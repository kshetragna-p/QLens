import type { DatasetReport, Engine } from './types.js';

const number = (value: number) => Math.round(value).toLocaleString('en-US');

/** Prints the report and returns whether every check passed. */
export function printReport(engine: Engine, { load, tables, checks }: DatasetReport): boolean {
  console.log(`\n${engine}`);
  if (tables.length === 0) {
    console.log('  No dataset. Load one with: npm run db:seed');
    return true;
  }
  if (load) console.log(`  Loaded: ${load.size}, seed ${load.seed}, at ${load.loadedAt.toISOString()}`);

  const line = (cells: string[]) =>
    console.log(`  ${cells[0]?.padEnd(13)}${cells[1]?.padStart(12)}${cells[2]?.padStart(12)}${cells[3]?.padStart(10)}  ${cells[4]}`);
  line(['', 'exact', 'estimated', 'size', 'fingerprint']);
  for (const table of tables) {
    line([
      table.name,
      number(table.exactRows),
      table.estimatedRows === null ? 'unknown' : number(table.estimatedRows),
      `${(table.totalBytes / 1024 / 1024).toFixed(1)} MB`,
      table.fingerprint.slice(0, 12),
    ]);
  }

  console.log('  Indexes');
  for (const table of tables) console.log(`    ${table.name}: ${table.indexes.join(', ')}`);

  console.log('  Checks');
  for (const { name, violations } of checks) {
    console.log(`    ${violations === 0 ? 'pass' : 'FAIL'}  ${name}${violations === 0 ? '' : ` (${number(violations)})`}`);
  }
  return checks.every(({ violations }) => violations === 0);
}
