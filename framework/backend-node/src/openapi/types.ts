/**
 * TypeScript types for the client (docs/openapi.md, "TypeScript types for the client"), from the OpenAPI document:
 * one interface per row type, and the function map that types `client.rpc` (`{ args, returns }` per function).
 *
 * Only the JSON Schema subset produced by framework/spec/openapi-functions.sql is handled.
 */

type Schema = {
  type?: string;
  format?: string;
  enum?: string[];
  items?: Schema;
  anyOf?: Schema[];
  $ref?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  description?: string;
};

interface Operation {
  operationId: string;
  summary?: string;
  description?: string;
  tags?: string[];
  requestBody?: { content: { 'application/json': { schema: Schema } } };
  responses: Record<string, { content?: { 'application/json': { schema: Schema } } }>;
}

export interface ApiDocument {
  paths: Record<string, { post?: Operation }>;
  components?: { schemas?: Record<string, Schema> };
}

export interface ApiTypesOptions {
  /** The name of the function map, for example `DemoFunctions`. */
  name: string;
  /** How to regenerate the file, written in its header. */
  command: string;
}

const REF = '#/components/schemas/';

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

/** TypeScript names for the row schemas: the singular type name, with the schema in front if two collide. */
function rowNames(schemas: string[]): Map<string, string> {
  const short = (name: string) => pascal(singular(name.slice(name.indexOf('.') + 1)));
  const counts = new Map<string, number>();
  for (const name of schemas) counts.set(short(name), (counts.get(short(name)) ?? 0) + 1);
  return new Map(schemas.map((name) => [name, counts.get(short(name))! > 1 ? pascal(name.slice(0, name.indexOf('.'))) + short(name) : short(name)]));
}

function isNull(schema: Schema): boolean {
  return schema.type === 'null';
}

function typeOf(schema: Schema, names: Map<string, string>): string {
  if (schema.$ref) {
    const name = names.get(schema.$ref.slice(REF.length));
    if (!name) throw new Error(`Unknown schema: ${schema.$ref}`);
    return name;
  }
  if (schema.anyOf) {
    return schema.anyOf.map((s) => (isNull(s) ? 'null' : typeOf(s, names))).join(' | ');
  }
  if (schema.enum) {
    return schema.enum.map(quote).join(' | ');
  }
  switch (schema.type) {
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'array': {
      const item = typeOf(schema.items ?? {}, names);
      return /[ |]/.test(item) ? `(${item})[]` : `${item}[]`;
    }
    case undefined:
      return 'unknown'; // json / jsonb: any value
    default:
      throw new Error(`Unsupported schema type: ${schema.type}`);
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
  const lines = text.replaceAll('*/', '*\\/').split('\n');
  return lines.length === 1
    ? [`${indent}/** ${lines[0]} */`]
    : [`${indent}/**`, ...lines.map((line) => `${indent} * ${line}`.trimEnd()), `${indent} */`];
}

/** The TypeScript source: row interfaces and the function map, in a stable order. */
export function generateApiTypes(document: ApiDocument, options: ApiTypesOptions): string {
  const operations = Object.values(document.paths)
    .map((path) => path.post)
    .filter((op): op is Operation => !!op?.tags?.includes('functions'))
    .sort((a, b) => a.operationId.localeCompare(b.operationId));

  // Only the row schemas the functions use (not the framework's own, like StoredFile).
  const schemas = document.components?.schemas ?? {};
  const used = new Set<string>();
  const visit = (schema: Schema | undefined) => {
    if (!schema) return;
    if (schema.$ref?.startsWith(REF)) {
      const name = schema.$ref.slice(REF.length);
      if (!used.has(name)) {
        used.add(name);
        Object.values(schemas[name]?.properties ?? {}).forEach(visit);
      }
    }
    schema.anyOf?.forEach(visit);
    visit(schema.items);
    Object.values(schema.properties ?? {}).forEach(visit);
  };
  for (const op of operations) {
    visit(op.requestBody?.content['application/json'].schema);
    visit(op.responses['200']?.content?.['application/json'].schema);
  }
  const rows = [...used].sort();
  const names = rowNames(rows);

  const out: string[] = [
    `// Generated by \`${options.command}\` from the database's exposed SQL functions (docs/openapi.md). Do not edit.`,
    '//',
    '// Function results are typed without null: SQL cannot declare a function that never returns null, and most never',
    '// do. Columns without NOT NULL are typed `| null`.',
    '',
  ];

  for (const row of rows) {
    const schema = schemas[row]!;
    out.push(...comment(schema.description, ''), `export interface ${names.get(row)} {`);
    const properties = schema.properties ?? {};
    // Column order: `required` lists every column, in table order.
    const order = [...(schema.required ?? []), ...Object.keys(properties).filter((p) => !schema.required?.includes(p))];
    for (const property of order) {
      const column = properties[property]!;
      out.push(...comment(column.description, '  '), `  ${key(property)}: ${typeOf(column, names)};`);
    }
    out.push('}', '');
  }

  // An empty interface on one line.
  for (let i = 1; i < out.length; i++) {
    if (out[i] === '}' && out[i - 1]!.endsWith(' {')) out.splice(i - 1, 2, out[i - 1]! + '}');
  }

  out.push(`/** The exposed SQL functions, to type \`client.rpc\` (createClient<${options.name}>). */`);
  out.push(`export interface ${options.name} {`);
  for (const op of operations) {
    const args = op.requestBody?.content['application/json'].schema ?? {};
    const argList = Object.entries(args.properties ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, schema]) => `${key(name)}${args.required?.includes(name) ? '' : '?'}: ${typeOf(schema, names)}`);
    const result = op.responses['200']?.content?.['application/json'].schema;
    const returns = result ? typeOf(withoutNull(result), names) : 'void';
    out.push(
      ...comment(op.description, '  '),
      `  ${key(op.operationId)}: { args: { ${argList.join('; ')} }; returns: ${returns} };`.replace('{  }', '{}'),
    );
  }
  out.push('}', '');
  return out.join('\n');
}
