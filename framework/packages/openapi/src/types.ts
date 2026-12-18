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

export interface ApiTypesOptions {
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

/**
 * The TypeScript names of the database's types: rows (tables, composite types) by rowNames; an enum as written (not made
 * singular: analysis is Analysis), its schema in front when a row has that name already (the enum role, the table roles:
 * ProtectedRole and Role). Two that still share one stop the generator: the file wouldn't compile.
 */
function typeNames(names: string[], schemas: Record<string, Schema>, singular = true): Map<string, string> {
  const enums = names.filter((name) => schemas[name]?.enum);
  const result = rowNames(
    names.filter((name) => !enums.includes(name)),
    singular,
  );
  const taken = new Set(result.values());
  const short = (name: string) => pascal(name.slice(name.indexOf('.') + 1));
  const counts = new Map<string, number>();
  for (const name of enums) counts.set(short(name), (counts.get(short(name)) ?? 0) + 1);
  for (const name of enums) {
    const own = short(name);
    result.set(name, taken.has(own) || counts.get(own)! > 1 ? pascal(name.slice(0, name.indexOf('.'))) + own : own);
  }
  const byName = new Map<string, string>();
  for (const [schema, type] of result) {
    const other = byName.get(type);
    if (other) throw new Error(`${other} and ${schema} have the same TypeScript name, ${type}: rename one`);
    byName.set(type, schema);
  }
  return result;
}

/** TypeScript names for the row schemas: the type name (singular, or as written), with the schema in front if two collide. */
function rowNames(schemas: string[], inSingular = true): Map<string, string> {
  const short = (name: string) => {
    const own = name.slice(name.indexOf('.') + 1);
    return pascal(inSingular ? singular(own) : own);
  };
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

/** Core's Temporal type for each date and time format (docs/database/types.md). */
const TEMPORAL: Record<string, string> = {
  'date-time': 'Temporal.Instant',
  'local-date-time': 'Temporal.PlainDateTime',
  date: 'Temporal.PlainDate',
  time: 'Temporal.PlainTime',
  duration: 'Temporal.Duration',
};

/** Turns schemas into TypeScript types; `$ref`s to schemas without a name are written inline. */
class Types {
  private readonly names: Map<string, string>;
  private readonly schemas: Record<string, Schema>;
  /**
   * As core's pool gives the values (db-types: the backend's own queries, docs/database/types.md), not as JSON
   * (api-types): dates and times Temporal values, bigint (format int64) a number, numeric (format decimal) a string.
   */
  private readonly driver: boolean;

  constructor(names: Map<string, string>, schemas: Record<string, Schema>, driver = false) {
    this.names = names;
    this.schemas = schemas;
    this.driver = driver;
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
        return (this.driver && TEMPORAL[schema.format ?? '']) || 'string';
      case 'integer':
      case 'number':
        return this.driver && schema.format === 'decimal' ? 'string' : 'number';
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
export function generateApiTypes(document: ApiDocument, options: ApiTypesOptions): string {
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
  const rows = [...used].filter((name) => name.includes('.')).sort();
  const clientTypes = [...used].filter((name) => CLIENT_TYPES.includes(name)).sort();
  const names = typeNames(rows, schemas);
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
    names.set(name, name);
  }
  const types = new Types(names, schemas);

  const out: string[] = [
    ...(options.endpoints
      ? [
          `// Generated by \`${options.command}\` from the database's exposed SQL functions and the project spec`,
          "// (the backend's openapi.yaml, docs/database/openapi.md). Do not edit.",
        ]
      : [
          `// Generated by \`${options.command}\` from the database's exposed SQL functions (docs/database/openapi.md). Do not edit.`,
        ]),
    '//',
    '// Function results are typed without null: SQL cannot declare a function that never returns null, and most never',
    '// do. Columns without NOT NULL are typed `| null`.',
    '',
  ];
  if (clientTypes.length > 0) {
    out.push(`import type { ${imports.join(', ')} } from '@unobase/client';`, '');
  }

  out.push(...rowSource(rows, schemas, names, types));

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
 * The database's types, in order (api-types' and db-types'): an interface per row type (table, view, composite type),
 * its columns in table order; a named union per enum (none: never).
 */
function rowSource(rows: string[], schemas: Record<string, Schema>, names: Map<string, string>, types: Types): string[] {
  const out: string[] = [];
  for (const row of rows) {
    const schema = schemas[row]!;
    // A PostgreSQL enum: a named union of its values, for the rows and functions that use it, and the project's code.
    if (schema.enum) {
      const values = schema.enum.length > 0 ? schema.enum.map(literal).join(' | ') : 'never';
      out.push(...comment(schema.description, ''), `export type ${names.get(row)} = ${values};`, '');
      continue;
    }
    out.push(...comment(schema.description, ''), `export interface ${names.get(row)} {`);
    const properties = schema.properties ?? {};
    // Column order: `required` lists every column, in table order.
    const order = [...(schema.required ?? []), ...Object.keys(properties).filter((p) => !schema.required?.includes(p))];
    for (const property of order) {
      const column = properties[property]!;
      out.push(...comment(column.description, '  '), `  ${key(property)}: ${types.of(column)};`);
    }
    out.push('}', '');
  }
  return out;
}

/** An empty interface on one line. */
function collapseEmpty(out: string[]): void {
  for (let i = 1; i < out.length; i++) {
    if (out[i] === '}' && out[i - 1]!.endsWith(' {')) out.splice(i - 1, 2, out[i - 1]! + '}');
  }
}

/**
 * The backend's types (`unobase db-types`, docs/get-started/backend.md): every table, view, composite type and enum of
 * the project's schemas (`document` from openapi-functions.sql with all of them), for its own queries (`db.asUser`).
 * The same rules as api-types' rows: names, nullable columns, hints, enums. The frontend's types stay api-types'.
 */
export function generateDbTypes(document: ApiDocument, options: { command: string }): string {
  const schemas = document.components?.schemas ?? {};
  const rows = Object.keys(schemas).filter((name) => name.includes('.')).sort();
  // Named as written, not made singular: a name is unique in its schema, so the table profiles and the type profile
  // (an API shape) don't clash.
  const names = typeNames(rows, schemas, false);
  const out = [
    `// Generated by \`${options.command}\` from the project's tables, views and types (docs/get-started/backend.md). Do not edit.`,
    '//',
    "// For the backend's own queries: the frontend's types are api-types'. Columns without NOT NULL are typed `| null`.",
    '',
    ...rowSource(rows, schemas, names, new Types(names, schemas, true)),
  ];
  collapseEmpty(out);
  return out.join('\n');
}
