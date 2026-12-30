import type { Document } from 'mongodb';

type Hint = string | Document | undefined;

/** The commands QLens accepts. The key order is MongoDB's own: the command name first. */
export interface FindCommand {
  find: string;
  filter: Document;
  projection?: Document | undefined;
  sort?: Document | undefined;
  skip?: number | undefined;
  limit?: number | undefined;
  hint?: Hint;
}

export interface CountCommand {
  countDocuments: string;
  filter: Document;
  skip?: number | undefined;
  limit?: number | undefined;
  hint?: Hint;
}

export interface AggregateCommand {
  aggregate: string;
  pipeline: Document[];
  hint?: Hint;
}

export type MongoCommand = FindCommand | CountCommand | AggregateCommand;
