import { DEFAULT_SEED, SIZES, type SizeName } from './generator/generate.js';
import { ENGINES, type DatasetRequest, type Engine } from './types.js';

export const COMMANDS = ['seed', 'reset', 'inspect'] as const;
export type Command = (typeof COMMANDS)[number];

export interface Arguments {
  command: Command;
  engines: readonly Engine[];
  request: DatasetRequest;
}

export const USAGE = `Usage:
  npm run db:seed    [small|medium|large] [postgres|mongodb] [seed=NUMBER]
  npm run db:reset   [postgres|mongodb]
  npm run db:inspect [postgres|mongodb]`;

/**
 * Plain words in any order, not --flags. Passing flags through npm needs "--", which
 * PowerShell can remove before npm sees it.
 */
export function parseArguments(words: readonly string[]): Arguments {
  const [command, ...rest] = words;
  if (!isOneOf(COMMANDS, command)) throw new Error(`Unknown command "${command ?? ''}".\n${USAGE}`);

  let sizeName: SizeName = 'small';
  let seed = DEFAULT_SEED;
  const engines = new Set<Engine>();

  for (const word of rest) {
    const seedMatch = /^seed=(\d{1,9})$/.exec(word);
    if (isOneOf(ENGINES, word)) engines.add(word);
    else if (command === 'seed' && isOneOf(Object.keys(SIZES) as SizeName[], word)) sizeName = word;
    else if (command === 'seed' && seedMatch) seed = Number(seedMatch[1]);
    else throw new Error(`"${word}" is not valid for ${command}.\n${USAGE}`);
  }

  return {
    command,
    engines: engines.size > 0 ? [...engines] : ENGINES,
    request: { sizeName, size: SIZES[sizeName], seed },
  };
}

function isOneOf<T extends string>(allowed: readonly T[], value: string | undefined): value is T {
  return (allowed as readonly (string | undefined)[]).includes(value);
}
