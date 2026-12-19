import { ApiError } from '@unobase/core';
import type { RequestReader } from '@unobase/core/internal';
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';

import { type ProjectSpec, ProjectSpecError, rpcOverrideName } from './project.ts';

/**
 * The arguments of the project's routes, checked against its openapi.yaml before their code runs
 * (docs/database/openapi.md, "Arguments, checked"): the JSON body, the query string and the parts of the path. A wrong
 * one is a 400, with the codes and messages of `/rpc` where it has the same error.
 */

type Json = Record<string, unknown>;
type Components = Record<string, Json | undefined>;

interface Input {
  name: string;
  required: boolean;
  /** Several values: a repeated query parameter. */
  list: boolean;
  check: ValidateFunction;
}

interface Operation {
  method: string;
  /** The path's parts: a fixed one, or an expression whose groups are the parameters. */
  parts: (string | { pattern: RegExp; names: string[] })[];
  path: Input[];
  query: Input[];
  /** A function moved to code: an unknown argument of its query string is refused, as SQL does. */
  isFunction: boolean;
  body: { check: ValidateFunction; required: boolean; otherTypes: string[] } | null;
}

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'query'];
/** Formats of the types' generator (docs/database/types.md) that JSON Schema doesn't have: not checked. */
const OWN_FORMATS = ['local-date-time', 'decimal'];
const ID = 'unobase';
const NOT_AN_OBJECT = 'The request body must be a JSON object of named arguments';

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isJson = (type: string): boolean => /^application\/(json|.+\+json)$/.test(type);

/** The check of every described operation, or a {@link ProjectSpecError} for a schema that can't be one. */
export function argumentsCheck(
  file: string,
  project: ProjectSpec,
  framework: { components?: Components },
): (request: RequestReader) => Promise<void> {
  const components = {
    schemas: { ...framework.components?.['schemas'], ...project.components.schemas },
    responses: { ...framework.components?.['responses'], ...project.components.responses },
  };
  const body = schemas({ components });
  // Texts (the query string, the path) read as the types described: `2` for an integer.
  const text = schemas({ components }, true);
  const problems: string[] = [];
  const compile = (ajv: Ajv2020, schema: unknown, what: string): ValidateFunction => {
    try {
      return ajv.compile(absolute(schema) as Json);
    } catch (e) {
      problems.push(`${what}: ${(e as Error).message}`);
      return ajv.compile({});
    }
  };

  const operations: Operation[] = [];
  for (const [path, item] of Object.entries(project.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!isObject(operation)) continue;
      const where = `${method.toUpperCase()} ${path}`;
      const inputs = (place: string): Input[] =>
        parameters(item, operation)
          .filter((parameter) => parameter['in'] === place && parameter['schema'] !== undefined)
          .map((parameter) => ({
            name: String(parameter['name']),
            required: parameter['required'] === true,
            list: isList(parameter['schema'], components.schemas),
            check: compile(
              text,
              { type: 'object', properties: { value: parameter['schema'] } },
              `${where}: the schema of "${String(parameter['name'])}"`,
            ),
          }));
      operations.push({
        method: method.toUpperCase(),
        parts: path.split('/').map(partOf),
        path: inputs('path'),
        query: inputs('query'),
        isFunction: rpcOverrideName(path) !== null,
        body: bodyOf(operation, (schema) => compile(body, schema, `${where}: the schema of its body`)),
      });
    }
  }
  if (problems.length > 0) throw new ProjectSpecError(file, problems);
  // A fixed part before a parameter: `/orders/last` isn't an `/orders/{id}`.
  operations.sort((a, b) => fixedFirst(a).localeCompare(fixedFirst(b)));

  return async (request) => {
    const found = find(operations, request);
    if (!found) return;
    checkTexts(found.operation.path, (name) => (found.values[name] === undefined ? [] : [found.values[name]]));
    checkQuery(found.operation, request.url.searchParams);
    if (found.operation.body) await checkBody(found.operation.body, request);
  };
}

function schemas(document: Json, coerceTypes = false): Ajv2020 {
  // The document has more than schemas (`strict`), and an error names the value it refused (`verbose`).
  const ajv = new Ajv2020({ strict: false, verbose: true, coerceTypes });
  ajvFormats.default(ajv);
  for (const format of OWN_FORMATS) ajv.addFormat(format, true);
  ajv.addSchema(document, ID);
  return ajv;
}

/** `#/components/schemas/Order`, as seen from a schema outside the document. */
function absolute(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(absolute);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key,
      key === '$ref' && typeof v === 'string' && v.startsWith('#/components/') ? `${ID}${v}` : absolute(v),
    ]),
  );
}

/** An operation's parameters, over its path's of the same name. */
function parameters(item: Json, operation: Json): Json[] {
  const all = [...list(item['parameters']), ...list(operation['parameters'])];
  return [...new Map(all.map((parameter) => [`${String(parameter['in'])} ${String(parameter['name'])}`, parameter])).values()];
}

const list = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);

function isList(schema: unknown, named: Json): boolean {
  if (!isObject(schema)) return false;
  const ref = /^#\/components\/schemas\/(.+)$/.exec(String(schema['$ref'] ?? ''))?.[1];
  if (ref) return isList(named[ref], {});
  return [schema['type']].flat().includes('array');
}

function bodyOf(operation: Json, compile: (schema: unknown) => ValidateFunction): Operation['body'] {
  const body = operation['requestBody'];
  if (!isObject(body) || !isObject(body['content'])) return null;
  const types = Object.keys(body['content']);
  const json = types.find(isJson);
  const schema = json && (body['content'][json] as Json | null)?.['schema'];
  if (schema === undefined || schema === '') return null;
  return { check: compile(schema), required: body['required'] === true, otherTypes: types.filter((type) => !isJson(type)) };
}

function partOf(part: string): Operation['parts'][number] {
  if (!part.includes('{')) return decoded(part).toLowerCase();
  const names: string[] = [];
  const source = part.split(/(\{[^}]+\})/).map((piece) => {
    if (!piece.startsWith('{')) return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    names.push(piece.slice(1, -1));
    return '(.+)';
  });
  return { pattern: new RegExp(`^${source.join('')}$`, 'is'), names };
}

const fixedFirst = ({ parts }: Operation): string => parts.map((part) => (typeof part === 'string' ? '0' : '1')).join('');

/**
 * The operation of a request. Its address is read as the most tolerant framework does (another case, a last slash), and
 * as it was sent where the framework routes it so.
 */
function find(
  operations: readonly Operation[],
  request: RequestReader,
): { operation: Operation; values: Record<string, string> } | null {
  const address = (request.sent ?? request.path).split('?')[0]!.replace(/^https?:\/\/[^/]+/i, '');
  const segments = address.replace(/\/+$/, '').split('/').map(decoded);
  const methods = request.method === 'HEAD' ? ['HEAD', 'GET'] : [request.method];
  for (const method of methods) {
    for (const operation of operations) {
      if (operation.method !== method || operation.parts.length !== segments.length) continue;
      const values: Record<string, string> = {};
      const matches = operation.parts.every((part, i) => {
        if (typeof part === 'string') return part === segments[i]!.toLowerCase();
        const groups = part.pattern.exec(segments[i]!);
        part.names.forEach((name, n) => (values[name] = groups?.[n + 1] ?? ''));
        return groups !== null;
      });
      if (matches) return { operation, values };
    }
  }
  return null;
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function checkQuery(operation: Operation, params: URLSearchParams): void {
  if (operation.isFunction) {
    const known = new Set(operation.query.map((input) => input.name));
    // With a body, the arguments are there: the query string isn't read.
    if (!operation.body) refuseUnknown([...new Set(params.keys())].filter((name) => !known.has(name)));
  }
  checkTexts(operation.query, (name) => params.getAll(name));
}

function checkTexts(inputs: readonly Input[], valuesOf: (name: string) => string[]): void {
  refuseMissing(inputs.filter((input) => input.required && valuesOf(input.name).length === 0).map((input) => input.name));
  for (const { name, list, check } of inputs) {
    const values = valuesOf(name);
    if (values.length === 0) continue;
    if (!list && values.length > 1) throw invalid(`${name} must be given once`);
    if (!check({ value: list ? [...values] : values[0] })) {
      const error = check.errors![0]!;
      throw invalid(`${[name, ...pathOf(error).slice(1)].join('.')} ${messageOf(error)}`);
    }
  }
}

async function checkBody(body: NonNullable<Operation['body']>, request: RequestReader): Promise<void> {
  // Described in another type too (a form): the route reads it.
  const type = (request.header('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (body.otherTypes.includes(type)) return;

  const text = new TextDecoder().decode(await request.peek());
  const empty = text.trim() === '';
  if (empty && !body.required) return;
  let value: unknown = {};
  if (!empty) {
    try {
      value = JSON.parse(text);
    } catch {
      throw invalid('invalid input syntax for type json'); // PostgreSQL's words, as /rpc answers
    }
  }
  if (body.check(value)) {
    if (empty) throw ApiError.badRequest('invalid_body', 'The request body is missing');
    return;
  }
  const error = body.check.errors![0]!;
  if (error.instancePath === '') {
    if (error.keyword === 'type') {
      throw ApiError.badRequest('invalid_body', error.schema === 'object' ? NOT_AN_OBJECT : `The request body ${messageOf(error)}`);
    }
    if (isObject(value) && (error.keyword === 'required' || error.keyword === 'additionalProperties')) {
      const schema = error.parentSchema as { properties?: Json; required?: string[]; patternProperties?: Json; additionalProperties?: unknown };
      const given = value;
      if (schema.additionalProperties === false) {
        const patterns = Object.keys(schema.patternProperties ?? {}).map((pattern) => new RegExp(pattern, 'u'));
        refuseUnknown(
          Object.keys(given).filter((name) => !Object.hasOwn(schema.properties ?? {}, name) && !patterns.some((p) => p.test(name))),
        );
      }
      refuseMissing((schema.required ?? []).filter((name) => !Object.hasOwn(given, name)));
    }
    throw ApiError.badRequest('invalid_body', `The request body ${messageOf(error)}`);
  }
  throw invalid(`${pathOf(error).join('.')} ${messageOf(error)}`);
}

const invalid = (message: string): ApiError => ApiError.badRequest('invalid_input', message);

/** As `/rpc` says it (`argumentProblem` of the rpc feature). */
function refuseUnknown(names: string[]): void {
  if (names.length > 0) throw ApiError.badRequest('unknown_argument', `Unknown argument(s): ${names.sort().join(', ')}`);
}

function refuseMissing(names: string[]): void {
  if (names.length > 0) throw ApiError.badRequest('missing_argument', `Missing argument(s): ${names.sort().join(', ')}`);
}

/** `/address/city` → `address`, `city`. */
const pathOf = (error: ErrorObject): string[] =>
  error.instancePath
    .split('/')
    .slice(1)
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));

function messageOf(error: ErrorObject): string {
  const message = error.message ?? 'is not valid';
  if (error.keyword === 'enum') return `${message}: ${(error.schema as unknown[]).join(', ')}`;
  if (error.keyword === 'type') return `must be ${[error.schema].flat().join(' or ')}`;
  return message;
}
