import { BSON, type Document } from 'mongodb';
import {
  MONGO_FILTER_OPERATORS,
  MONGO_JAVASCRIPT_OPERATORS,
  MONGO_PIPELINE_STAGES,
  MONGO_WRITE_STAGES,
} from '../config/query-rules.js';
import type { MongoCommand } from '../types/mongo-command.js';
import { AppError, UnsupportedQueryError } from '../utils/app-error.js';

const MAX_DEPTH = 50;

/**
 * Checks every collection, operator and stage in a command, at any depth. Errors name the
 * exact place, for example pipeline[1].$lookup.pipeline[0].
 */
export function checkMongoCommand(command: MongoCommand): void {
  if ('aggregate' in command) {
    checkCollectionName(command.aggregate, 'aggregate');
    checkPipeline(command.pipeline, 'pipeline', 0);
    return;
  }

  if ('find' in command) {
    checkCollectionName(command.find, 'find');
    checkExpression(command.projection, 'projection', 0);
    checkExpression(command.sort, 'sort', 0);
  } else {
    checkCollectionName(command.countDocuments, 'countDocuments');
  }
  checkFilter(command.filter, 'filter', 0);
}

/** Every collection the command reads, including the ones joined inside a pipeline. */
export function collectionsUsedBy(command: MongoCommand): string[] {
  if ('find' in command) return [command.find];
  if ('countDocuments' in command) return [command.countDocuments];

  const names = new Set([command.aggregate]);
  const visit = (pipeline: Document[]) => {
    for (const stage of pipeline) {
      const lookup = (stage.$lookup ?? stage.$graphLookup) as Document | undefined;
      if (lookup?.from) names.add(String(lookup.from));
      if (lookup?.pipeline) visit(lookup.pipeline as Document[]);

      const union = stage.$unionWith as string | Document | undefined;
      if (typeof union === 'string') names.add(union);
      else if (union) {
        if (union.coll) names.add(String(union.coll));
        if (union.pipeline) visit(union.pipeline as Document[]);
      }
      for (const branch of Object.values((stage.$facet ?? {}) as Record<string, Document[]>)) visit(branch);
    }
  };
  visit(command.pipeline);
  return [...names];
}

function checkCollectionName(name: unknown, path: string): void {
  if (typeof name !== 'string' || name === '') {
    throw new UnsupportedQueryError(`${path} must be the name of a collection.`);
  }
  if (name.startsWith('system.') || name.includes('$') || name.includes('\0')) {
    throw new UnsupportedQueryError(`${path}: "${name}" is not a collection you can query.`);
  }
}

function checkPipeline(value: unknown, path: string, depth: number): void {
  if (!Array.isArray(value)) throw new UnsupportedQueryError(`${path} must be a list of stages.`);

  value.forEach((stage: unknown, index) => {
    const stagePath = `${path}[${index}]`;
    const entries = isPlainObject(stage) ? Object.entries(stage) : [];
    const [entry] = entries;
    if (!entry || entries.length !== 1) {
      throw new UnsupportedQueryError(`${stagePath} must be an object with exactly one stage.`);
    }

    const [name, body] = entry;
    rejectForbidden(name, stagePath);
    if (!includes(MONGO_PIPELINE_STAGES, name)) {
      throw new UnsupportedQueryError(`${stagePath}: ${name} is not a supported stage.`);
    }
    checkStage(name, body, `${stagePath}.${name}`, depth + 1);
  });
}

function checkStage(name: string, body: unknown, path: string, depth: number): void {
  if (name === '$match') return checkFilter(body, path, depth);
  if (name === '$unionWith' && typeof body === 'string') return checkCollectionName(body, path);

  // Finds forbidden operators anywhere in the stage, wherever they are nested.
  checkExpression(body, path, depth);
  if (!isPlainObject(body)) return;

  if (name === '$lookup' || name === '$graphLookup') {
    // $lookup without "from" reads $documents, which this engine does not support.
    checkCollectionName(body.from, `${path}.from`);
    if (body.restrictSearchWithMatch) {
      checkFilter(body.restrictSearchWithMatch, `${path}.restrictSearchWithMatch`, depth);
    }
  }
  if (name === '$unionWith') checkCollectionName(body.coll, `${path}.coll`);
  if ('pipeline' in body && (name === '$lookup' || name === '$unionWith')) {
    checkPipeline(body.pipeline, `${path}.pipeline`, depth);
  }
  if (name === '$facet') {
    for (const [branch, pipeline] of Object.entries(body)) checkPipeline(pipeline, `${path}.${branch}`, depth);
  }
}

/** In a filter every operator must be on the list. */
function checkFilter(value: unknown, path: string, depth: number): void {
  walk(value, path, depth, (key, child, childPath, childDepth) => {
    if (!key.startsWith('$')) return true;
    rejectForbidden(key, childPath);
    if (!includes(MONGO_FILTER_OPERATORS, key)) {
      throw new UnsupportedQueryError(`${childPath} is not a supported filter operator.`);
    }
    if (key !== '$expr') return true;
    // $expr switches to the aggregation language, which has other operators.
    checkExpression(child, childPath, childDepth);
    return false;
  });
}

/**
 * Aggregation expressions have about 150 operators, and all but the JavaScript ones only
 * compute a value. So here the dangerous ones are refused, and MongoDB reports unknown ones.
 */
function checkExpression(value: unknown, path: string, depth: number): void {
  walk(value, path, depth, (key, _child, childPath) => {
    rejectForbidden(key, childPath);
    return true;
  });
}

function rejectForbidden(name: string, path: string): void {
  if (includes(MONGO_JAVASCRIPT_OPERATORS, name)) {
    throw new UnsupportedQueryError(`${path}: ${name} runs JavaScript in the database, so it is not allowed.`);
  }
  if (includes(MONGO_WRITE_STAGES, name)) {
    throw new UnsupportedQueryError(`${path}: ${name} writes to a collection. QLens is read-only.`);
  }
}

type Visitor = (key: string, child: unknown, path: string, depth: number) => boolean;

/** Visits every key at every depth. The visitor returns false to skip what is below. */
function walk(value: unknown, path: string, depth: number, visit: Visitor): void {
  if (depth > MAX_DEPTH) throw new AppError(400, 'INVALID_COMMAND', `The query is nested deeper than ${MAX_DEPTH} levels.`);
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, `${path}[${index}]`, depth + 1, visit));
  } else if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      const childPath = `${path}.${key}`;
      if (visit(key, child, childPath, depth + 1)) walk(child, childPath, depth + 1, visit);
    }
  }
}

/**
 * Dates, object IDs and similar are values, not structure. This tests the real class rather
 * than a marker field, because a user could write a field called "_bsontype" to hide an
 * operator from the checks above.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp) &&
    !(value instanceof BSON.BSONValue)
  );
}

function includes(list: readonly string[], value: string): boolean {
  return list.includes(value);
}
