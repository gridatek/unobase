import type { APIRequestContext, APIResponse } from '@playwright/test';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/**
 * Checks HTTP responses against the OpenAPI document (docs/database/openapi.md): the framework's fixed spec
 * (framework/packages/openapi/spec/openapi.yaml) with the demo's own spec merged in (projects/demo/backend/openapi.yaml, its custom
 * endpoints). The status code must be documented for the path and method, and a JSON body must match its schema.
 *
 * The API tests' clients (helpers.ts) check every response, so each test also proves the backend follows the spec.
 * Paths described nowhere must answer a JSON error (401 or 404), but Better Auth's under /api/auth: its own documentation
 * describes those.
 */

const SPEC_FILE = join(__dirname, '../../../../framework/packages/openapi/spec/openapi.yaml');
const PROJECT_SPEC_FILE = join(__dirname, '../../backend/openapi.yaml');
const SPEC_ID = 'openapi';
const METHODS = ['get', 'query', 'post', 'put', 'patch', 'delete', 'head'] as const;

interface Operation {
  responses: Record<string, Response | Ref>;
}
interface Response {
  content?: Record<string, { schema?: unknown }>;
}
interface Ref {
  $ref: string;
}
interface Spec {
  paths: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>>;
  components: Record<string, Record<string, unknown>>;
}

const spec = parse(readFileSync(SPEC_FILE, 'utf8')) as Spec;
// Merged like the backend does (framework/packages/openapi/src/project.ts), which also checks its rules at startup.
const project = parse(readFileSync(PROJECT_SPEC_FILE, 'utf8')) as Partial<Spec>;
Object.assign(spec.paths, project.paths);
for (const [kind, entries] of Object.entries(project.components ?? {})) {
  spec.components[kind] = { ...spec.components[kind], ...entries };
}
// OpenAPI 3.2 schemas, like 3.1's, are JSON Schema 2020-12. The whole document is registered so `$ref`s resolve; strict mode is
// off because the document also has OpenAPI keywords (paths, responses…).
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema(spec, SPEC_ID);

/** Spec paths with their pattern; literal paths first, so `/api/storage/files` wins over a template. */
const paths = Object.keys(spec.paths)
  .sort((a, b) => Number(a.includes('{')) - Number(b.includes('{')))
  .map((path) => ({
    path,
    pattern: new RegExp(`^${path.replace(/\{[^}]+\}/g, '[^/]+')}$`),
  }));

function pointer(...parts: string[]): string {
  return parts.map((p) => p.replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
}

function validate(schemaPointer: string, value: unknown): string | null {
  const check = ajv.getSchema(`${SPEC_ID}#/${schemaPointer}`);
  if (!check) {
    throw new Error(`No schema at #/${schemaPointer}`);
  }
  return check(value) ? null : ajv.errorsText(check.errors, { dataVar: 'body' });
}

async function jsonBody(response: APIResponse): Promise<unknown> {
  const contentType = response.headers()['content-type'] ?? '';
  if (!contentType.startsWith('application/json')) {
    throw new Error(`expected a JSON body, got Content-Type "${contentType}"`);
  }
  return response.json();
}

/** Throws if the response doesn't follow the spec. */
export async function checkResponse(method: string, url: string, response: APIResponse): Promise<void> {
  const path = new URL(url, 'http://localhost').pathname;
  const status = response.status();
  const where = `${method.toUpperCase()} ${path} → ${status}`;
  try {
    const match = paths.find((p) => p.pattern.test(path));
    if (!match) {
      if (path.startsWith('/api/auth/')) return;
      if (status !== 401 && status !== 404) {
        throw new Error('a path the spec does not describe must answer 401 or 404');
      }
      const problem = validate(pointer('components', 'schemas', 'Error'), await jsonBody(response));
      if (problem) throw new Error(problem);
      return;
    }

    const name = method.toLowerCase() as (typeof METHODS)[number];
    const operation = spec.paths[match.path]![name];
    if (!operation) {
      throw new Error(`the spec has no ${method.toUpperCase()} ${match.path}`);
    }
    const code = operation.responses[String(status)] ? String(status) : 'default';
    let found = operation.responses[code];
    if (!found) {
      throw new Error(`status ${status} is not documented for ${method.toUpperCase()} ${match.path}`);
    }
    let base = pointer('paths', match.path, name, 'responses', code);
    if ('$ref' in found) {
      base = found.$ref.slice(2); // '#/components/responses/X'
      found = base.split('/').reduce<any>((node, key) => node[key.replaceAll('~1', '/').replaceAll('~0', '~')], spec);
    }
    const content = (found as Response).content;
    if (!content) {
      const body = await response.body();
      if (body.length > 0) throw new Error(`expected no body, got ${body.length} bytes`);
      return;
    }
    if (content['application/json']) {
      const problem = validate(`${base}/${pointer('content', 'application/json', 'schema')}`, await jsonBody(response));
      if (problem) throw new Error(problem);
    }
  } catch (e) {
    throw new Error(
      `Response does not follow framework/packages/openapi/spec/openapi.yaml: ${where}: ${(e as Error).message}`,
    );
  }
}

/** The same client, with every response checked against the spec. */
export function checked(client: APIRequestContext): APIRequestContext {
  return new Proxy(client, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof property !== 'string' || typeof value !== 'function') {
        return value;
      }
      if ((METHODS as readonly string[]).includes(property) || property === 'fetch') {
        return async (url: string, options?: { method?: string }) => {
          const response: APIResponse = await value.call(target, url, options);
          const method = property === 'fetch' ? (options?.method ?? 'GET') : property;
          await checkResponse(method, url, response);
          return response;
        };
      }
      return value.bind(target);
    },
  });
}
