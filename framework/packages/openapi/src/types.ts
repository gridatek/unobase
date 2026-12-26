/**
 * TypeScript types of the project's own endpoints (docs/database/openapi.md, "Custom endpoints"), from its spec: one per
 * schema, and the endpoint map that types the client's `get/post/put/patch/delete` (`{ path, body, returns }` per
 * operation) and its `rpc`, for a function moved to code. `unobase types` writes them after the database's types,
 * which are Supabase's generator's (docs/database/types.md).
 */
import { loadProjectSpec, rpcOverrideName } from './project.ts';
import { fixedSpec } from './routes.ts';

type Schema = {
  type?: string | string[];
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
  summary?: string;
  description?: string;
  parameters?: Parameter[];
  requestBody?: { content: Content };
  responses?: Record<string, Response>;
}

const REF = '#/components/schemas/';
const RESPONSE_REF = '#/components/responses/';
const METHODS = ['get', 'query', 'post', 'put', 'patch', 'delete'] as const;

/** Framework schemas the client exports a type for. */
const CLIENT_TYPES = ['User', 'StoredFile'];

/**
 * The types of the endpoints of `file`, the project's openapi.yaml, whose map is named `map`. `databaseType`: how the
 * file they go to names a table, a view, a composite type or an enum (`public.projects`), or null when there is none.
 */
export function endpointTypes(file: string, map: string, databaseType: (name: string) => string | null): string {
  const framework = fixedSpec();
  const spec = loadProjectSpec(file, framework);
  if (!spec) throw new Error(`no spec at ${file}`);
  const own = spec.components.schemas as Record<string, Schema>;
  const schemas = { ...(framework.components!.schemas as Record<string, Schema>), ...own };
  const responses = { ...framework.components!['responses'], ...spec.components.responses } as Record<string, Response>;
  const named = (name: string): string | null => {
    if (Object.hasOwn(own, name)) return name;
    if (CLIENT_TYPES.includes(name)) return `import('@unobase/client').${name}`;
    if (!name.includes('.')) return null;
    const type = databaseType(name);
    if (!type) throw new Error(`${file}: ${REF}${name}: no table, view, composite type or enum of the project's database`);
    return type;
  };

  const out: string[] = [];
  const types = new Types(named, schemas);
  for (const [name, schema] of Object.entries(own).sort(([a], [b]) => a.localeCompare(b))) {
    out.push(...comment(schema.description, ''));
    if ((schema.type === 'object' || !schema.type) && schema.properties && typeof schema.additionalProperties !== 'object') {
      out.push(`export interface ${name} {`);
      for (const [property, s] of Object.entries(schema.properties)) {
        const optional = schema.required?.includes(property) ? '' : '?';
        out.push(...comment(s.description, '  '), `  ${key(property)}${optional}: ${types.of(s)};`);
      }
      out.push('}', '');
    } else {
      out.push(`export type ${name} = ${types.of(schema)};`, '');
    }
  }

  out.push("/** The project's own endpoints (the backend's openapi.yaml), to type the client: createClient<Database, …>. */", `export interface ${map} {`);
  for (const path of Object.keys(spec.paths).sort()) {
    const item = spec.paths[path] as Partial<Record<(typeof METHODS)[number], Operation>> & { parameters?: Parameter[] };
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const parameters = [...(item.parameters ?? []), ...(operation.parameters ?? [])];
      const withIds = path.replace(/\{[^}]+\}/g, '${string}');
      const exact = path.includes('{') ? `\`${withIds}\`` : quote(path);
      const address = parameters.some((p) => p.in === 'query') ? `${exact} | \`${withIds}?\${string}\`` : exact;
      const status = Object.keys(operation.responses ?? {}).filter((s) => /^2\d\d$/.test(s)).sort()[0];
      const success = status ? operation.responses![status]! : {};
      const result = json((success.$ref ? responses[success.$ref.slice(RESPONSE_REF.length)] : success)?.content);
      out.push(
        ...comment(operation.summary ?? operation.description, '  '),
        `  ${quote(`${method.toUpperCase()} ${path}`)}: { path: ${address}; body: ${bodyType(path, operation, parameters, types)}; returns: ${result ? types.of(result) : 'void'} };`,
      );
    }
  }
  out.push('}', '');
  return out.join('\n');
}

/** What a call sends; for a function moved to code, its arguments, in the query string too (`client.rpc`). */
function bodyType(path: string, operation: Operation, parameters: Parameter[], types: Types): string {
  const content = operation.requestBody?.content;
  const body = json(content);
  if (body) return types.of(body);
  if (content) return content['multipart/form-data'] ? 'FormData' : 'Blob';
  const query = parameters.filter((p) => p.in === 'query');
  if (!rpcOverrideName(path) || query.length === 0) return 'never';
  return types.of({
    type: 'object',
    properties: Object.fromEntries(query.map((p) => [p.name!, p.schema ?? {}])),
    required: query.filter((p) => p.required).map((p) => p.name!),
  });
}

/** Turns schemas into TypeScript types; `$ref`s to schemas without a name are written inline. */
class Types {
  private readonly named: (schema: string) => string | null;
  private readonly schemas: Record<string, Schema>;
  constructor(named: (schema: string) => string | null, schemas: Record<string, Schema>) {
    this.named = named;
    this.schemas = schemas;
  }

  of(schema: Schema): string {
    if (schema.$ref) {
      const target = schema.$ref.slice(REF.length);
      const name = this.named(target);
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
        return 'string';
      case 'integer':
      case 'number':
        return 'number';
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

function isNull(schema: Schema): boolean {
  return schema.type === 'null';
}

function literal(value: unknown): string {
  return typeof value === 'string' ? quote(value) : JSON.stringify(value);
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

/** The JSON schema of a response or request content, if any. */
function json(content: Content | undefined): Schema | undefined {
  return content?.['application/json']?.schema;
}
