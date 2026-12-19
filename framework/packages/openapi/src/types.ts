/**
 * TypeScript types for the client (docs/database/openapi.md, "TypeScript types for the client"), from the OpenAPI document:
 * one interface per row type, and the function map that types `client.rpc` (`{ args, returns }` per function); with a
 * project spec (docs/database/openapi.md, "Custom endpoints"), also one type per schema of the spec, and the endpoint map that
 * types `client.get/post/put/patch/delete` (`{ path, body, returns }` per operation).
 *
 * The JSON Schema produced by framework/packages/openapi/spec/openapi-functions.sql is handled, plus what a hand-written spec usually
 * has: `type` (also a list with 'null'), `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`,
 * `anyOf`, `oneOf`, `allOf`, `$ref`.
 */

import { type ProjectSpec, rpcOverrideName } from './project.ts';

type Schema = {
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  const?: unknown;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  $ref?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  description?: string;
  /** A row schema's columns whose JSON name differs: JSON name → SQL name (openapi-functions.sql, for unobase types). */
  'x-columns'?: Record<string, string>;
  /** A composite type (CREATE TYPE), not a table or a view: it has no rows (openapi-functions.sql, for unobase types). */
  'x-composite'?: boolean;
};

type Content = Record<string, { schema?: Schema }>;

interface Response {
  $ref?: string;
  content?: Content;
}

interface Parameter {
  in?: string;
  name?: string;
  required?: boolean;
  schema?: Schema;
}

interface Operation {
  operationId: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Parameter[];
  requestBody?: { content: Content; required?: boolean };
  responses: Record<string, Response>;
}

export interface ApiDocument {
  paths: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>>;
  components?: { schemas?: Record<string, Schema>; responses?: Record<string, Response> };
}

export interface TypesOptions {
  /** The name of the function map, for example `DemoFunctions`. */
  name: string;
  /** How to regenerate the file, written in its header. */
  command: string;
  /** The project's spec and the name of its endpoint map, for example `DemoEndpoints`. */
  endpoints?: { name: string; spec: ProjectSpec };
}

const REF = '#/components/schemas/';
const RESPONSE_REF = '#/components/responses/';
const METHODS = ['get', 'query', 'post', 'put', 'patch', 'delete'] as const;

/**
 * Framework schemas the client exports a type for: used by name, imported from @unobase/client. When a row type has
 * the name (a project's own `users` table gives `User`), the client's is imported as `UnobaseUser`.
 */
const CLIENT_TYPES = ['User', 'Session', 'StoredFile'];

/**
 * The singular of a table name, by simple English rules (best effort): `projects` → `project`, `categories` →
 * `category`, `addresses` → `address`, `boxes` → `box`, `statuses` → `status`, `warehouses` → `warehouse`.
 */
export function singular(word: string): string {
  if (/ies$/.test(word)) return word.slice(0, -3) + 'y';
  if (/(ss|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (/[tbrnp]uses$/.test(word)) return word.slice(0, -2); // statuses, buses, viruses, bonuses, campuses
  if (/[^su]s$/.test(word)) return word.slice(0, -1);
  if (/[^s]ses$/.test(word) || /uses$/.test(word)) return word.slice(0, -1); // cases, responses, houses
  return word;
}

function pascal(words: string): string {
  return words
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join('');
}

/** The TypeScript names of the database's types: of their JSON (Project, and enums), and of the tables' rows (ProjectRow). */
interface TypeNames {
  json: Map<string, string>;
  rows: Map<string, string>;
}

/**
 * The TypeScript names of the database's types: tables, views and composite types by rowNames; an enum as written (not
 * made singular: analysis is Analysis), its schema in front when one of them has that name already (the enum role, the
 * table roles: ProtectedRole and Role). A table `tickets` and a composite type `ticket` are both Ticket: it is the JSON
 * of the one the API answers (`used`), the type's when neither is; the table keeps its row, TicketRow. Two that still
 * share a name stop the generator: the file wouldn't compile.
 */
function typeNames(names: string[], schemas: Record<string, Schema>, used: Set<string>): TypeNames {
  const enums = names.filter((name) => schemas[name]?.enum);
  const composites = rowNames(names.filter((name) => schemas[name]?.['x-composite']));
  const tables = rowNames(names.filter((name) => !enums.includes(name) && !composites.has(name)));
  const clash = (one: string, other: string, type: string) =>
    new Error(`${one} and ${other} have the same TypeScript name, ${type}: rename one`);

  const json = new Map([...composites, ...tables]);
  for (const [table, type] of tables) {
    const composite = [...composites].find(([, name]) => name === type)?.[0];
    if (!composite) continue;
    if (used.has(table) && used.has(composite)) throw clash(composite, table, type);
    json.delete(used.has(table) ? composite : table);
  }

  const taken = new Set([...composites.values(), ...tables.values()]);
  const short = (name: string) => pascal(name.slice(name.indexOf('.') + 1));
  const counts = new Map<string, number>();
  for (const name of enums) counts.set(short(name), (counts.get(short(name)) ?? 0) + 1);
  for (const name of enums) {
    const own = short(name);
    json.set(name, taken.has(own) || counts.get(own)! > 1 ? pascal(name.slice(0, name.indexOf('.'))) + own : own);
  }

  const rows = new Map([...tables].map(([table, type]) => [table, rowType(type)]));
  const byName = new Map<string, string>();
  const take = (type: string, what: string) => {
    const other = byName.get(type);
    if (other) throw clash(other, what, type);
    byName.set(type, what);
  };
  for (const [schema, type] of json) take(type, schema);
  for (const [table, type] of rows) take(type, `a row of ${table}`);
  return { json, rows };
}

/** The type of a table's rows, next to the one of its JSON: Project, ProjectRow. */
function rowType(name: string): string {
  return `${name}Row`;
}

/** TypeScript names for the row schemas: the singular type name, with the schema in front if two collide. */
function rowNames(schemas: string[]): Map<string, string> {
  const short = (name: string) => pascal(singular(name.slice(name.indexOf('.') + 1)));
  const counts = new Map<string, number>();
  for (const name of schemas) counts.set(short(name), (counts.get(short(name)) ?? 0) + 1);
  return new Map(
    schemas.map((name) => [
      name,
      counts.get(short(name))! > 1 ? pascal(name.slice(0, name.indexOf('.'))) + short(name) : short(name),
    ]),
  );
}

function isNull(schema: Schema): boolean {
  return schema.type === 'null';
}

function literal(value: unknown): string {
  return typeof value === 'string' ? quote(value) : JSON.stringify(value);
}

/** Each date and time format's Temporal type, and its name in the values map (docs/database/types.md). */
const TEMPORAL: Record<string, { type: string; value: string }> = {
  'date-time': { type: 'Temporal.Instant', value: 'instant' },
  'local-date-time': { type: 'Temporal.PlainDateTime', value: 'dateTime' },
  date: { type: 'Temporal.PlainDate', value: 'date' },
  time: { type: 'Temporal.PlainTime', value: 'time' },
  duration: { type: 'Temporal.Duration', value: 'duration' },
};

/**
 * Where a value holds what JSON can't carry, for the client (`createClient({ values })`): a date or time's kind,
 * `bigint`, `decimal`; an array's item's (`[…]`); an object's fields' (`{ … }`, only those that hold one). None: undefined.
 */
type Shape = string | Shape[] | { [field: string]: Shape };

function shapeOf(schema: Schema | undefined, schemas: Record<string, Schema>): Shape | undefined {
  if (!schema) return undefined;
  if (schema.$ref) return shapeOf(schemas[schema.$ref.slice(REF.length)], schemas);
  const members = schema.anyOf ?? schema.oneOf;
  if (members) {
    // A nullable value: its other member's; a union of several: none (which one it is, JSON doesn't say).
    const values = members.filter((member) => !isNull(member));
    return values.length === 1 ? shapeOf(values[0], schemas) : undefined;
  }
  if (Array.isArray(schema.type)) {
    const types = schema.type.filter((type) => type !== 'null');
    return types.length === 1 ? shapeOf({ ...schema, type: types[0] }, schemas) : undefined;
  }
  if (schema.type === 'string') return TEMPORAL[schema.format ?? '']?.value;
  if (schema.type === 'integer' && schema.format === 'int64') return 'bigint';
  if (schema.type === 'number' && schema.format === 'decimal') return 'decimal';
  if (schema.type === 'array') {
    const item = shapeOf(schema.items, schemas);
    return item === undefined ? undefined : [item];
  }
  if (schema.properties && !schema.enum) {
    const fields = Object.entries(schema.properties).flatMap(([name, field]) => {
      const shape = shapeOf(field, schemas);
      return shape === undefined ? [] : [[name, shape] as const];
    });
    return fields.length > 0 ? Object.fromEntries(fields) : undefined;
  }
  return undefined;
}

function shapeSource(shape: Shape): string {
  if (typeof shape === 'string') return quote(shape);
  if (Array.isArray(shape)) return `[${shapeSource(shape[0]!)}]`;
  return `{ ${Object.entries(shape)
    .map(([name, field]) => `${key(name)}: ${shapeSource(field)}`)
    .join(', ')} }`;
}

/** Turns schemas into TypeScript types; `$ref`s to schemas without a name are written inline. */
class Types {
  private readonly names: Map<string, string>;
  private readonly schemas: Record<string, Schema>;
  constructor(names: Map<string, string>, schemas: Record<string, Schema>) {
    this.names = names;
    this.schemas = schemas;
  }

  of(schema: Schema): string {
    if (schema.$ref) {
      const target = schema.$ref.slice(REF.length);
      const name = this.names.get(target);
      if (name) return name;
      const inline = this.schemas[target];
      if (!inline || !schema.$ref.startsWith(REF)) throw new Error(`Unknown schema: ${schema.$ref}`);
      return this.of(inline);
    }
    if (schema.anyOf || schema.oneOf) {
      return (schema.anyOf ?? schema.oneOf)!.map((s) => (isNull(s) ? 'null' : this.wrap(this.of(s)))).join(' | ');
    }
    if (schema.allOf) {
      return schema.allOf.map((s) => this.wrap(this.of(s))).join(' & ');
    }
    if (schema.const !== undefined) {
      return literal(schema.const);
    }
    if (schema.enum) {
      return schema.enum.map(literal).join(' | ');
    }
    if (Array.isArray(schema.type)) {
      return schema.type
        .map((type) => (type === 'null' ? 'null' : this.wrap(this.of({ ...schema, type }))))
        .join(' | ');
    }
    switch (schema.type) {
      case 'string':
        // The project's values (docs/database/types.md): as core's pool and the client give them.
        return TEMPORAL[schema.format ?? '']?.type ?? 'string';
      case 'integer':
      case 'number':
        return schema.format === 'decimal' ? 'string' : 'number';
      case 'boolean':
        return 'boolean';
      case 'null':
        return 'null';
      case 'array': {
        const item = this.of(schema.items ?? {});
        return /[ |&]/.test(item) ? `(${item})[]` : `${item}[]`;
      }
      case 'object':
        return this.object(schema);
      case undefined:
        return schema.properties ? this.object(schema) : 'unknown'; // json / jsonb: any value
      default:
        throw new Error(`Unsupported schema type: ${schema.type}`);
    }
  }

  /** An inline object type. */
  private object(schema: Schema): string {
    const fields = Object.entries(schema.properties ?? {}).map(
      ([name, s]) => `${key(name)}${schema.required?.includes(name) ? '' : '?'}: ${this.of(s)}`,
    );
    const extra = schema.additionalProperties;
    if (fields.length === 0) {
      return extra === false
        ? 'Record<string, never>'
        : `Record<string, ${typeof extra === 'object' ? this.of(extra) : 'unknown'}>`;
    }
    const object = `{ ${fields.join('; ')} }`;
    return typeof extra === 'object' ? `${object} & Record<string, ${this.of(extra)}>` : object;
  }

  private wrap(type: string): string {
    return / [|&] /.test(type) && !type.startsWith('{') ? `(${type})` : type;
  }
}

/** Without the `null` that SQL results always allow (see the file header in the output). */
function withoutNull(schema: Schema): Schema {
  if (schema.anyOf) {
    const rest = schema.anyOf.filter((s) => !isNull(s));
    return rest.length === 1 ? withoutNull(rest[0]!) : { anyOf: rest };
  }
  if (schema.type === 'array' && schema.items) {
    return { ...schema, items: withoutNull(schema.items) };
  }
  return schema;
}

/** A single-quoted string literal (the workspace's style). */
function quote(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

function key(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : quote(name);
}

function comment(text: string | undefined, indent: string): string[] {
  if (!text) return [];
  const lines = text.trimEnd().replaceAll('*/', '*\\/').split('\n');
  return lines.length === 1
    ? [`${indent}/** ${lines[0]} */`]
    : [`${indent}/**`, ...lines.map((line) => `${indent} * ${line}`.trimEnd()), `${indent} */`];
}

/** Every schema name a schema refers to, through the components. */
function collectRefs(schema: Schema | undefined, schemas: Record<string, Schema>, used: Set<string>): void {
  if (!schema) return;
  if (schema.$ref?.startsWith(REF)) {
    const name = schema.$ref.slice(REF.length);
    if (!used.has(name)) {
      used.add(name);
      collectRefs(schemas[name], schemas, used);
    }
  }
  for (const s of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) {
    collectRefs(s, schemas, used);
  }
  collectRefs(schema.items, schemas, used);
  if (typeof schema.additionalProperties === 'object') collectRefs(schema.additionalProperties, schemas, used);
  Object.values(schema.properties ?? {}).forEach((s) => collectRefs(s, schemas, used));
}

/** An operation of the project's spec. */
interface Endpoint {
  method: (typeof METHODS)[number];
  path: string;
  operation: Operation;
  pathParameters: Parameter[];
}

function endpointsOf(spec: ProjectSpec | undefined): Endpoint[] {
  const out: Endpoint[] = [];
  for (const path of Object.keys(spec?.paths ?? {}).sort()) {
    // RPC functions moved to code are typed with the functions (client.rpc), not as endpoints.
    if (rpcOverrideName(path)) continue;
    const item = spec!.paths[path] as Record<string, unknown>;
    for (const method of METHODS) {
      if (item[method]) {
        out.push({
          method,
          path,
          operation: item[method] as Operation,
          pathParameters: (item['parameters'] as Parameter[] | undefined) ?? [],
        });
      }
    }
  }
  return out;
}

/** The JSON schema of a response or request content, if any. */
function json(content: Content | undefined): Schema | undefined {
  return content?.['application/json']?.schema;
}

/** The TypeScript source: row interfaces, the function map and the project's endpoints, in a stable order. */
/**
 * The project's TypeScript types (`unobase types`, docs/database/types.md), the same in its frontend and its backend:
 * every table, view, composite type and enum of `document` (openapi-functions.sql with all of them), the exposed
 * functions, the project spec's endpoints, and the values map the client reads its results with.
 */
export function generateTypes(document: ApiDocument, options: TypesOptions): string {
  // A function (`/rpc/<name>`) answers one or more methods (@method): its main operation (operationId: its name) types
  // it, else its first one; GET's arguments are query parameters, the others' a JSON body.
  const operations = Object.entries(document.paths)
    .flatMap(([path, item]) => {
      const found = METHODS.map((method) => item[method]).filter((op): op is Operation => !!op?.tags?.includes('functions'));
      if (found.length === 0) return [];
      const name = path.startsWith('/rpc/') ? path.slice('/rpc/'.length) : found[0]!.operationId;
      const main = found.find((op) => op.operationId === name) ?? found[0]!;
      return [{ ...main, operationId: name, requestBody: main.requestBody ?? queryArguments(main) }];
    })
    .sort((a, b) => a.operationId.localeCompare(b.operationId));

  const schemas = document.components?.schemas ?? {};
  const responses = document.components?.responses ?? {};
  const resolve = (response: Response): Response =>
    response.$ref?.startsWith(RESPONSE_REF) ? (responses[response.$ref.slice(RESPONSE_REF.length)] ?? {}) : response;
  const success = (op: Operation): Response | undefined => {
    const status = Object.keys(op.responses ?? {})
      .filter((s) => /^2\d\d$/.test(s))
      .sort()[0];
    return status ? resolve(op.responses[status]!) : undefined;
  };

  // Only the row schemas the functions (and the endpoints) use: not the framework's own, like StoredFile.
  const used = new Set<string>();
  for (const op of operations) {
    collectRefs(json(op.requestBody?.content), schemas, used);
    collectRefs(json(op.responses['200']?.content), schemas, used);
  }
  const endpoints = endpointsOf(options.endpoints?.spec);
  const projectSchemas = Object.keys(options.endpoints?.spec.components.schemas ?? {}).sort();
  for (const name of projectSchemas) collectRefs({ $ref: REF + name }, schemas, used);
  for (const { operation } of endpoints) {
    collectRefs(json(operation.requestBody?.content), schemas, used);
    collectRefs(json(success(operation)?.content), schemas, used);
  }
  // Every row type, used by a function or not: the backend queries them.
  const rows = Object.keys(schemas).filter((name) => name.includes('.')).sort();
  const clientTypes = [...used].filter((name) => CLIENT_TYPES.includes(name)).sort();
  const { json: names, rows: rowTypes } = typeNames(rows, schemas, used);
  const imports = clientTypes.map((name) => {
    if (![...names.values()].includes(name)) {
      names.set(name, name);
      return name;
    }
    names.set(name, `Unobase${name}`);
    return `${name} as Unobase${name}`;
  });
  for (const name of projectSchemas) {
    const taken = [...names].find(([, value]) => value === name);
    if (taken) {
      throw new Error(`Schema "${name}" of the project spec has the same TypeScript name as the row type ${taken[0]}`);
    }
    const row = [...rowTypes].find(([, value]) => value === name)?.[0];
    if (row) throw new Error(`Schema "${name}" of the project spec has the same TypeScript name as a row of ${row}`);
    names.set(name, name);
  }
  const types = new Types(names, schemas);

  const out: string[] = [
    `// Generated by \`${options.command}\` from the project's database: its tables, views, types and exposed SQL functions`,
    ...(options.endpoints
      ? ["// and the backend's spec (openapi.yaml), docs/database/types.md. Do not edit."]
      : ['// (docs/database/types.md). Do not edit.']),
    '//',
    '// The same in the frontend and the backend: dates and times are Temporal values, bigint a number, numeric a string.',
    '// Project is JSON, as the API answers it (camelCase): of a composite type, or of a table or view. ProjectRow is a',
    "// row of a table or view, as SQL gives it to the backend's own queries (the columns' names).",
    '// Function results are typed without null: SQL cannot declare a function that never returns null, and most never',
    '// do. Columns without NOT NULL are typed `| null`.',
    '',
  ];
  if (clientTypes.length > 0) {
    out.push(`import type { ${imports.join(', ')} } from '@unobase/client';`, '');
  }

  out.push(...rowSource(rows, schemas, { json: names, rows: rowTypes }, types));

  for (const name of projectSchemas) {
    const schema = schemas[name]!;
    out.push(...comment(schema.description, ''));
    const isInterface = (schema.type === 'object' || (!schema.type && schema.properties)) && schema.properties;
    if (isInterface && typeof schema.additionalProperties !== 'object') {
      out.push(`export interface ${name} {`);
      for (const [property, s] of Object.entries(schema.properties!)) {
        const optional = schema.required?.includes(property) ? '' : '?';
        out.push(...comment(s.description, '  '), `  ${key(property)}${optional}: ${types.of(s)};`);
      }
      out.push('}', '');
    } else {
      // Not a plain object: a type alias (written without its own name, which would refer to itself).
      out.push(
        `export type ${name} = ${new Types(new Map([...names].filter(([n]) => n !== name)), schemas).of(schema)};`,
        '',
      );
    }
  }

  collapseEmpty(out);

  out.push(`/** The exposed SQL functions, to type \`client.rpc\` (createClient<${options.name}>). */`);
  out.push(`export interface ${options.name} {`);
  for (const op of operations) {
    const args = json(op.requestBody?.content) ?? {};
    const argList = Object.entries(args.properties ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, schema]) => `${key(name)}${args.required?.includes(name) ? '' : '?'}: ${types.of(schema)}`);
    const result = json(op.responses['200']?.content);
    const returns = result ? types.of(withoutNull(result)) : 'void';
    out.push(
      ...comment(op.description, '  '),
      `  ${key(op.operationId)}: { args: { ${argList.join('; ')} }; returns: ${returns} };`.replace('{  }', '{}'),
    );
  }
  out.push('}', '');

  if (options.endpoints) {
    const { name } = options.endpoints;
    out.push(
      `/** The project's own endpoints (the backend's openapi.yaml), to type client.get/post/put/patch/delete. */`,
      `export interface ${name} {`,
    );
    for (const { method, path, operation, pathParameters } of endpoints) {
      const parameters = [...pathParameters, ...(operation.parameters ?? [])];
      const template = path.includes('{');
      const base = template ? `\`${path.replace(/\{[^}]+\}/g, '${string}')}\`` : quote(path);
      const withQuery = template
        ? `\`${path.replace(/\{[^}]+\}/g, '${string}')}?\${string}\``
        : `\`${path}?\${string}\``;
      const pathType = parameters.some((p) => p.in === 'query') ? `${base} | ${withQuery}` : base;
      const content = operation.requestBody?.content;
      const bodySchema = json(content);
      const body = bodySchema
        ? types.of(bodySchema)
        : content?.['multipart/form-data']
          ? 'FormData'
          : content
            ? 'Blob'
            : 'never';
      const result = json(success(operation)?.content);
      const returns = result ? types.of(result) : 'void';
      out.push(
        ...comment(operation.summary ?? operation.description, '  '),
        `  ${quote(`${method.toUpperCase()} ${path}`)}: { path: ${pathType}; body: ${body}; returns: ${returns} };`,
      );
    }
    out.push('}', '');
  }

  collapseEmpty(out);

  // The values map: per function and endpoint, where its result holds values JSON can't carry.
  const entries = (list: [string, Shape | undefined][]) =>
    list.flatMap(([name, shape]) => (shape === undefined ? [] : [`${name}: ${shapeSource(shape)}`]));
  const functionValues = entries(operations.map((op) => [key(op.operationId), shapeOf(json(op.responses['200']?.content), schemas)]));
  const endpointValues = entries(
    endpoints.map(({ method, path, operation }) => [
      quote(`${method.toUpperCase()} ${path}`),
      shapeOf(json(success(operation)?.content), schemas),
    ]),
  );
  const section = (name: string, list: string[]) =>
    list.length > 0 ? [`  ${name}: {`, ...list.map((entry) => `    ${entry},`), '  },'] : [`  ${name}: {},`];
  out.push("/** Where the results hold values JSON can't carry (dates, bigint, numeric): for the client, createClient({ values }). */");
  if (functionValues.length === 0 && endpointValues.length === 0) {
    out.push('export const values = { functions: {}, endpoints: {} } as const;', '');
  } else {
    out.push('export const values = {', ...section('functions', functionValues), ...section('endpoints', endpointValues), '} as const;', '');
  }
  return out.join('\n');
}

/** GET's arguments, its query parameters, as the JSON body the other methods take: one object of them. */
function queryArguments(op: Operation): Operation['requestBody'] {
  const query = (op.parameters ?? []).filter((p): p is Parameter & { name: string } => p.in === 'query' && !!p.name);
  if (query.length === 0) return undefined;
  const schema: Schema = {
    type: 'object',
    properties: Object.fromEntries(query.map((p) => [p.name, p.schema ?? {}])),
    required: query.filter((p) => p.required).map((p) => p.name),
  };
  return { content: { 'application/json': { schema } } };
}

/**
 * The database's types, in order: two interfaces per table and view, its columns in table order: its JSON, as the API
 * answers it (Project: camelCase), unless a composite type has the name, and its row, as SQL gives it (ProjectRow: the
 * columns' names); a composite type's JSON; a named union per enum (none: never).
 */
function rowSource(rows: string[], schemas: Record<string, Schema>, names: TypeNames, types: Types): string[] {
  const out: string[] = [];
  // In a row, a column of a composite type is the text PostgreSQL writes, `(1,a)`: core's pool doesn't parse it.
  const sqlTypes = new Types(new Map(rows.map((name) => [name, schemas[name]!.enum ? names.json.get(name)! : 'string'])), schemas);
  for (const row of rows) {
    const schema = schemas[row]!;
    // A PostgreSQL enum: a named union of its values, for the rows and functions that use it, and the project's code.
    if (schema.enum) {
      const values = schema.enum.length > 0 ? schema.enum.map(literal).join(' | ') : 'never';
      out.push(...comment(schema.description, ''), `export type ${names.json.get(row)} = ${values};`, '');
      continue;
    }
    const properties = schema.properties ?? {};
    // Column order: `required` lists every column, in table order.
    const order = [...(schema.required ?? []), ...Object.keys(properties).filter((p) => !schema.required?.includes(p))];
    const body = (nameOf: (property: string) => string, of: Types) =>
      order.flatMap((property) => {
        const column = properties[property]!;
        return [...comment(column.description, '  '), `  ${key(nameOf(property))}: ${of.of(column)};`];
      });
    const jsonName = names.json.get(row);
    if (jsonName) {
      out.push(...comment(schema.description, ''), `export interface ${jsonName} {`, ...body((p) => p, types), '}', '');
    }
    const rowName = names.rows.get(row);
    if (rowName) {
      out.push(
        ...comment(`A row of ${row}, as SQL gives it.`, ''),
        `export interface ${rowName} {`,
        ...body((p) => schema['x-columns']?.[p] ?? p, sqlTypes),
        '}',
        '',
      );
    }
  }
  return out;
}

/** An empty interface on one line. */
function collapseEmpty(out: string[]): void {
  for (let i = 1; i < out.length; i++) {
    if (out[i] === '}' && out[i - 1]!.endsWith(' {')) out.splice(i - 1, 2, out[i - 1]! + '}');
  }
}
