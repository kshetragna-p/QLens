import type pg from 'pg';

type Column = [name: string, type: string, values: unknown[]];

/**
 * Inserts many rows with one statement. Each column travels as one array parameter, and
 * unnest() turns the arrays back into rows. This avoids one round trip per row, and also
 * PostgreSQL's limit of 65,535 parameters. Names here are constants, never user input.
 */
export async function bulkInsert(client: pg.Client, table: string, columns: Column[]): Promise<void> {
  const names = columns.map(([name]) => name).join(', ');
  const arrays = columns.map(([, type], index) => `$${index + 1}::${type}[]`).join(', ');
  await client.query(
    `INSERT INTO ${table} (${names}) SELECT * FROM unnest(${arrays})`,
    columns.map(([, , values]) => values),
  );
}
