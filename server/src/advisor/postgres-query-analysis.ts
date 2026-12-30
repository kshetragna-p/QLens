import { parse } from 'libpg-query';
import type { PostgresTable } from '../types/schema.js';

/**
 * What the advisor needs to know about a SELECT, read from PostgreSQL's own parse tree. Text
 * matching would mistake `WHERE note = 'customer_id = 1'` for a filter on customer_id.
 *
 * Only what a plain B-tree index can use is collected: comparisons of a column with a value,
 * joins of two columns, and ORDER BY columns. Everything else is listed as ignored, with a
 * reason, so that the advice can say what it did not consider.
 */
export interface QueryShape {
  /** Each table in FROM, by the name the query uses for it. */
  tables: TableReference[];
  predicates: ColumnPredicate[];
  joins: JoinCondition[];
  orderBy: SortColumn[];
  /** The LIMIT, when it is a plain number. */
  limit: number | null;
  ignored: IgnoredCondition[];
}

export interface TableReference {
  /** The alias, or the table name when there is none. */
  alias: string;
  table: PostgresTable;
}

export interface ColumnRef {
  alias: string;
  table: string;
  column: string;
}

export interface ColumnPredicate extends ColumnRef {
  kind: 'equality' | 'range';
  /** As written: =, IN, <, <=, >, >=, BETWEEN. */
  operator: string;
  /** Not written in the query, but implied through a join, as PostgreSQL also infers. */
  derivedFrom?: ColumnRef;
}

export interface JoinCondition {
  left: ColumnRef;
  right: ColumnRef;
}

export interface SortColumn extends ColumnRef {
  descending: boolean;
  /** NULLS FIRST or LAST written explicitly, which an index must then match. */
  explicitNulls: boolean;
}

export interface IgnoredCondition {
  reason: string;
}

type Node = Record<string, unknown>;

const isObject = (value: unknown): value is Node => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A node is { TypeName: { ...fields } }. Returns the type and its fields. */
function unwrap(node: unknown): [string, Node] | null {
  if (!isObject(node)) return null;
  const [entry] = Object.entries(node);
  return entry && isObject(entry[1]) ? [entry[0], entry[1]] : null;
}

const RANGE_OPERATORS = new Set(['<', '<=', '>', '>=']);

export async function analyzePostgresQuery(sql: string, tables: readonly PostgresTable[]): Promise<QueryShape> {
  const tree = (await parse(sql)) as { stmts?: { stmt?: unknown }[] };
  const statement = unwrap(tree.stmts?.[0]?.stmt);
  const shape: QueryShape = { tables: [], predicates: [], joins: [], orderBy: [], limit: null, ignored: [] };
  if (!statement || statement[0] !== 'SelectStmt') return shape;
  const select = statement[1];

  if (select.op && select.op !== 'SETOP_NONE') {
    shape.ignored.push({ reason: 'UNION, INTERSECT and EXCEPT are not analysed.' });
    return shape;
  }
  if (select.withClause) shape.ignored.push({ reason: 'The queries inside WITH are not analysed, only the main query.' });

  const resolver = new ColumnResolver(tables);
  const quals: unknown[] = [];
  for (const item of (select.fromClause as unknown[] | undefined) ?? []) collectFrom(item, resolver, quals, shape);
  shape.tables = resolver.references;

  if (select.whereClause) quals.push(select.whereClause);
  for (const qual of quals) for (const condition of conjuncts(qual, shape)) readCondition(condition, resolver, shape);
  addDerivedPredicates(shape);

  for (const item of (select.sortClause as unknown[] | undefined) ?? []) readSort(item, resolver, shape);
  const limit = unwrap(select.limitCount);
  if (limit?.[0] === 'A_Const') {
    const value = (limit[1].ival as Node | undefined)?.ival;
    if (typeof value === 'number') shape.limit = value;
  }
  return shape;
}

function collectFrom(item: unknown, resolver: ColumnResolver, quals: unknown[], shape: QueryShape): void {
  const node = unwrap(item);
  if (!node) return;
  const [type, fields] = node;
  if (type === 'RangeVar') {
    const name = String(fields.relname);
    const aliasName = (fields.alias as Node | undefined)?.aliasname;
    const alias = typeof aliasName === 'string' ? aliasName : name;
    const schema = typeof fields.schemaname === 'string' ? fields.schemaname : null;
    if (!resolver.add(alias, name, schema)) {
      shape.ignored.push({ reason: `${name} is not a table QLens knows, so it is not analysed.` });
    }
  } else if (type === 'JoinExpr') {
    collectFrom(fields.larg, resolver, quals, shape);
    collectFrom(fields.rarg, resolver, quals, shape);
    // An outer join's condition still decides which rows match, so an index helps it too.
    if (fields.quals) quals.push(fields.quals);
    if (Array.isArray(fields.usingClause)) shape.ignored.push({ reason: 'JOIN ... USING is not analysed.' });
  } else if (type === 'RangeSubselect') {
    shape.ignored.push({ reason: 'Subqueries in FROM are not analysed.' });
  } else {
    shape.ignored.push({ reason: 'A FROM item other than a table or join is not analysed.' });
  }
}

/** The parts of an AND. Conditions inside OR or NOT cannot all be served by one B-tree. */
function conjuncts(node: unknown, shape: QueryShape): unknown[] {
  const parsed = unwrap(node);
  if (parsed?.[0] !== 'BoolExpr') return [node];
  const { boolop, args } = parsed[1];
  if (boolop === 'AND_EXPR') return ((args as unknown[]) ?? []).flatMap((arg) => conjuncts(arg, shape));
  shape.ignored.push({
    reason: boolop === 'OR_EXPR' ? 'Conditions combined with OR are not used.' : 'Conditions inside NOT are not used.',
  });
  return [];
}

function readCondition(node: unknown, resolver: ColumnResolver, shape: QueryShape): void {
  const parsed = unwrap(node);
  if (!parsed) return;
  const [type, fields] = parsed;

  if (type === 'NullTest') {
    shape.ignored.push({ reason: 'IS NULL and IS NOT NULL conditions are not used.' });
    return;
  }
  if (type !== 'A_Expr') {
    shape.ignored.push({ reason: describeIgnored(type) });
    return;
  }

  const kind = fields.kind;
  const operator = String((unwrap((fields.name as unknown[] | undefined)?.[0])?.[1].sval as string | undefined) ?? '');
  const left = resolver.resolve(fields.lexpr);
  const right = kind === 'AEXPR_OP' ? resolver.resolve(fields.rexpr) : null;

  if (kind === 'AEXPR_OP' && operator === '=' && left && right && left.alias !== right.alias) {
    shape.joins.push({ left, right });
    return;
  }

  if (left && right) {
    shape.ignored.push({ reason: `Comparing two columns of ${left.table} with each other is not used.` });
    return;
  }

  // The column may be on either side: 5 < total_cents is a range on total_cents.
  const column = left && isConstant(fields.rexpr) ? left : right && isConstant(fields.lexpr) ? right : null;
  if (!column) {
    shape.ignored.push({ reason: conditionProblem(fields, left ?? right) });
    return;
  }

  if (kind === 'AEXPR_OP' && operator === '=') shape.predicates.push({ ...column, kind: 'equality', operator: '=' });
  else if (kind === 'AEXPR_OP' && RANGE_OPERATORS.has(operator)) shape.predicates.push({ ...column, kind: 'range', operator });
  else if (kind === 'AEXPR_IN' && operator === '=') shape.predicates.push({ ...column, kind: 'equality', operator: 'IN' });
  else if (kind === 'AEXPR_BETWEEN') shape.predicates.push({ ...column, kind: 'range', operator: 'BETWEEN' });
  else shape.ignored.push({ reason: conditionProblem(fields, column) });
}

function conditionProblem(fields: Node, column: ColumnRef | null): string {
  const on = column ? ` on ${column.column}` : '';
  switch (fields.kind) {
    case 'AEXPR_LIKE':
    case 'AEXPR_ILIKE':
      return `LIKE${on} is not used: a plain B-tree index serves it only for prefixes, and only with some collations.`;
    case 'AEXPR_OP':
      if (column) return `The operator ${operatorOf(fields)}${on} cannot use a B-tree index to narrow the search.`;
      return 'A condition that applies a function or arithmetic to a column cannot use a plain index on that column.';
    default:
      return `A ${String(fields.kind).replace('AEXPR_', '').toLowerCase()} condition${on} is not used.`;
  }
}

const operatorOf = (fields: Node) => String((unwrap((fields.name as unknown[] | undefined)?.[0])?.[1].sval as string | undefined) ?? '?');

function describeIgnored(type: string): string {
  if (type === 'SubLink') return 'Conditions with a subquery are not used.';
  if (type === 'FuncCall') return 'A condition that is a function call is not used.';
  return 'A condition of an unusual form is not used.';
}

/** A value fixed for the whole query: no column and no subquery anywhere inside it. */
function isConstant(node: unknown): boolean {
  if (Array.isArray(node)) return node.every(isConstant);
  const parsed = unwrap(node);
  if (!parsed) return node !== undefined;
  const [type, fields] = parsed;
  if (type === 'ColumnRef' || type === 'SubLink') return false;
  if (type === 'A_Const' || type === 'ParamRef') return true;
  return Object.values(fields).every((value) => (typeof value === 'object' ? isConstant(value) : true));
}

/**
 * If a.x = b.y and b.y = 5, then a.x = 5. PostgreSQL makes the same inference, so the scan of
 * a really does filter on x = 5, and an index on a.x can serve it.
 */
function addDerivedPredicates(shape: QueryShape): void {
  const same = (one: ColumnRef, other: ColumnRef) => one.alias === other.alias && one.column === other.column;
  for (const { left, right } of shape.joins) {
    for (const [from, to] of [
      [left, right],
      [right, left],
    ] as const) {
      const known = shape.predicates.find((predicate) => predicate.kind === 'equality' && !predicate.derivedFrom && same(predicate, from));
      if (known && !shape.predicates.some((predicate) => same(predicate, to))) {
        shape.predicates.push({ ...to, kind: 'equality', operator: '=', derivedFrom: from });
      }
    }
  }
}

function readSort(item: unknown, resolver: ColumnResolver, shape: QueryShape): void {
  const parsed = unwrap(item);
  if (parsed?.[0] !== 'SortBy') return;
  const column = resolver.resolve(parsed[1].node);
  if (!column) {
    shape.ignored.push({ reason: 'ORDER BY an expression or an output name is not used.' });
    shape.orderBy = [];
    return;
  }
  shape.orderBy.push({
    ...column,
    descending: parsed[1].sortby_dir === 'SORTBY_DESC',
    explicitNulls: parsed[1].sortby_nulls !== undefined && parsed[1].sortby_nulls !== 'SORTBY_NULLS_DEFAULT',
  });
}

/** Finds which table a column belongs to, as PostgreSQL would. */
class ColumnResolver {
  readonly references: TableReference[] = [];

  constructor(private readonly tables: readonly PostgresTable[]) {}

  add(alias: string, name: string, schema: string | null): boolean {
    // Without a schema, the demo tables are found through the search path, shop first.
    const matches = this.tables.filter((table) => table.name === name && (schema === null || table.schema === schema));
    const table = matches.find((candidate) => candidate.schema === 'shop') ?? matches[0];
    if (!table) return false;
    this.references.push({ alias, table });
    return true;
  }

  resolve(node: unknown): ColumnRef | null {
    const parsed = unwrap(node);
    if (parsed?.[0] !== 'ColumnRef') return null;
    const names = ((parsed[1].fields as unknown[] | undefined) ?? []).map((field) => unwrap(field)?.[1].sval);
    if (!names.every((name): name is string => typeof name === 'string')) return null;
    const column = names.at(-1);
    if (!column) return null;

    const qualifier = names.length >= 2 ? names.at(-2) : null;
    const candidates = this.references.filter(
      (reference) =>
        (qualifier === null || reference.alias === qualifier) &&
        reference.table.columns.some((candidate) => candidate.name === column),
    );
    // A name found in two tables is ambiguous, and PostgreSQL would reject the query.
    if (candidates.length !== 1) return null;
    const [reference] = candidates as [TableReference];
    return { alias: reference.alias, table: reference.table.name, column };
  }
}
