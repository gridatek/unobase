import { existsSync, readFileSync } from 'node:fs';

import { parse } from 'yaml';

/**
 * The project's own spec (docs/database/openapi.md, "Custom endpoints"): the backend's `openapi.yaml` (`openapi.file`),
 * written by hand, describing its routes. Checked when the backend starts and merged into `/openapi.json`, with the
 * rules below.
 */

/**
 * `/rpc/<name>`: an RPC function moved to the backend's code (docs/contributing/architecture.md, "Where the logic lives"). The only
 * framework path a project's spec can describe: its route replaces the SQL function of that name.
 */
const RPC_OVERRIDE = /^\/rpc\/([a-z_][a-z0-9_]*)$/;

/** The function name of an `/rpc/<name>` path a project's route may take over, or null. */
export function rpcOverrideName(path: string): string | null {
  return RPC_OVERRIDE.exec(path)?.[1] ?? null;
}

/** Paths of the framework: a project's spec can't describe them (except `/rpc/<name>`, see above). */
const RESERVED_PREFIXES = ['/auth', '/rpc', '/storage', '/realtime', '/actuator'];
const RESERVED_PATHS = ['/openapi.json', '/docs'];
const ALLOWED_KEYS = ['paths', 'components', 'tags'];
const ALLOWED_COMPONENTS = ['schemas', 'responses'];
const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace', 'query'];

export interface ProjectSpec {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, unknown>; responses: Record<string, unknown> };
  tags: unknown[];
}

interface Document {
  paths?: Record<string, unknown>;
  components?: Record<string, Record<string, unknown> | undefined>;
  tags?: unknown[];
  [key: string]: unknown;
}

export class ProjectSpecError extends Error {
  constructor(file: string, problems: string[]) {
    super(`Unobase: invalid project spec ${file}:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ProjectSpecError';
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isReserved(path: string): boolean {
  return RESERVED_PATHS.includes(path) || RESERVED_PREFIXES.some((p) => path === p || path.startsWith(p + '/'));
}

/** Every `$ref` in a value. */
function refs(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => refs(v, out));
  else if (isObject(value)) {
    for (const [key, v] of Object.entries(value)) {
      if (key === '$ref' && typeof v === 'string') out.push(v);
      else refs(v, out);
    }
  }
  return out;
}

/**
 * Reads and checks the project's spec against the framework's fixed spec. Returns null when the file doesn't exist
 * (a project without documented custom endpoints); throws {@link ProjectSpecError} when it breaks a rule.
 */
export function loadProjectSpec(file: string, framework: Document): ProjectSpec | null {
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = parse(readFileSync(file, 'utf8')) ?? {};
  } catch (e) {
    throw new ProjectSpecError(file, [`not valid YAML: ${(e as Error).message}`]);
  }
  const problems: string[] = [];
  if (!isObject(raw)) throw new ProjectSpecError(file, ['the file must be a YAML object']);

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.includes(key)) problems.push(`unknown key "${key}" (allowed: ${ALLOWED_KEYS.join(', ')})`);
  }
  const paths = raw['paths'] ?? {};
  const components = raw['components'] ?? {};
  const tags = raw['tags'] ?? [];
  const shapes = [
    ...(isObject(paths) ? [] : ['"paths" must be an object']),
    ...(isObject(components) ? [] : ['"components" must be an object']),
    ...(Array.isArray(tags) ? [] : ['"tags" must be a list']),
  ];
  if (shapes.length > 0) throw new ProjectSpecError(file, [...problems, ...shapes]);

  const spec: ProjectSpec = {
    paths: paths as ProjectSpec['paths'],
    components: { schemas: {}, responses: {} },
    tags: tags as unknown[],
  };

  for (const [path, item] of Object.entries(spec.paths)) {
    if (!path.startsWith('/')) problems.push(`path "${path}" must start with /`);
    else if (rpcOverrideName(path)) {
      problems.push(...rpcOverrideProblems(path, rpcOverrideName(path)!, item));
    } else if (isReserved(path) || framework.paths?.[path] !== undefined) {
      problems.push(`path "${path}" is the framework's (${[...RESERVED_PREFIXES, ...RESERVED_PATHS].join(', ')})`);
    }
    if (!isObject(item)) problems.push(`path "${path}" must be an object`);
    else {
      for (const method of Object.keys(item)) {
        if (!METHODS.includes(method) && method !== 'parameters' && method !== 'summary' && method !== 'description') {
          problems.push(`path "${path}": unknown method "${method}"`);
        }
      }
    }
  }

  for (const [kind, entries] of Object.entries(components as Record<string, unknown>)) {
    if (!ALLOWED_COMPONENTS.includes(kind)) {
      problems.push(`unknown component kind "${kind}" (allowed: ${ALLOWED_COMPONENTS.join(', ')})`);
      continue;
    }
    if (!isObject(entries)) {
      problems.push(`"components.${kind}" must be an object`);
      continue;
    }
    for (const name of Object.keys(entries)) {
      if (!NAME.test(name)) problems.push(`${kind} name "${name}" must match ${NAME.source}`);
      else if (framework.components?.[kind]?.[name] !== undefined) {
        problems.push(`${kind} name "${name}" is the framework's`);
      }
    }
    spec.components[kind as 'schemas' | 'responses'] = entries;
  }

  for (const ref of new Set(refs(spec))) {
    const match = /^#\/components\/(schemas|responses)\/([^/]+)$/.exec(ref);
    const exists =
      match &&
      (spec.components[match[1] as 'schemas' | 'responses'][match[2]!] !== undefined ||
        framework.components?.[match[1]!]?.[match[2]!] !== undefined);
    if (!exists) problems.push(`$ref "${ref}" points to no schema or response of the project or the framework`);
  }

  if (problems.length > 0) throw new ProjectSpecError(file, problems);
  return spec;
}

/** The methods a function moved to code may describe (@method, docs/get-started/backend.md, "Endpoints"). */
const RPC_OPERATIONS = ['get', 'query', 'post', 'put', 'patch', 'delete'];

/**
 * An `/rpc/<name>` path describes one function, like the generated ones: operations of its methods, each tagged
 * `functions`, one of them (its main method) with the function's name as operationId.
 */
function rpcOverrideProblems(path: string, name: string, item: unknown): string[] {
  if (!isObject(item)) return [];
  const problems: string[] = [];
  const others = Object.keys(item).filter((key) => METHODS.includes(key) && !RPC_OPERATIONS.includes(key));
  if (others.length > 0) {
    problems.push(`path "${path}" is an RPC function: its methods are ${RPC_OPERATIONS.join(', ')}, not ${others.join(', ')}`);
  }
  const operations = RPC_OPERATIONS.filter((method) => isObject(item[method])).map((method) => [method, item[method] as Record<string, unknown>] as const);
  if (operations.length === 0) {
    if (others.length > 0) return problems;
    return [...problems, `path "${path}" is an RPC function: it needs an operation (${RPC_OPERATIONS.join(', ')})`];
  }
  if (!operations.some(([, op]) => op['operationId'] === name)) {
    problems.push(`path "${path}": one operation, its main method, must have operationId "${name}"`);
  }
  for (const [method, op] of operations) {
    if (!Array.isArray(op['tags']) || !op['tags'].includes('functions')) {
      problems.push(`path "${path}": ${method}: tags must include "functions"`);
    }
  }
  return problems;
}

/** Adds the project's paths, components and tags to the document (after the fixed spec and the functions). */
export function mergeProjectSpec(document: Document, project: ProjectSpec): void {
  document.paths = { ...document.paths, ...project.paths };
  const components = (document.components ??= {});
  components['schemas'] = { ...components['schemas'], ...project.components.schemas };
  components['responses'] = { ...components['responses'], ...project.components.responses };
  if (project.tags.length > 0) document.tags = [...(document.tags ?? []), ...project.tags];
}

/** `/custom/projects/{id}` and `/custom/projects/:id` → `/custom/projects/{}`. */
function shape(path: string): string {
  return path.replace(/\{[^}]+\}/g, '{}').replace(/:[^/]+/g, '{}');
}

/**
 * Warnings (dev mode, docs/database/openapi.md): routes of the project that the spec doesn't describe, and operations of the
 * spec without a route. `routes` are the app's routes; the framework's own paths are left out.
 */
export function compareRoutes(project: ProjectSpec | null, routes: { method: string; path: string }[]): string[] {
  const described = new Set<string>();
  for (const [path, item] of Object.entries(project?.paths ?? {})) {
    for (const method of Object.keys(item)) {
      if (METHODS.includes(method)) described.add(`${method.toUpperCase()} ${shape(path)}`);
    }
  }
  const actual = new Map<string, string>();
  for (const route of routes) {
    if (route.method === 'ALL' || route.path.includes('*')) continue;
    if (isReserved(route.path) && !rpcOverrideName(route.path)) continue;
    actual.set(`${route.method.toUpperCase()} ${shape(route.path)}`, `${route.method.toUpperCase()} ${route.path}`);
  }
  const warnings: string[] = [];
  for (const [key, route] of actual) {
    if (!described.has(key)) warnings.push(`route ${route} is not described in the project spec (openapi.yaml)`);
  }
  for (const key of described) {
    if (!actual.has(key))
      warnings.push(`the project spec describes ${key.replaceAll('{}', '{…}')}, but no route answers it`);
  }
  return warnings;
}

/** A camelCase JSON name, as the API answers them (docs/get-started/backend.md, "Endpoints"). */
const CAMEL_CASE = /^[a-z][A-Za-z0-9]*$/;

/**
 * The JSON properties of the project spec not in camelCase, as warnings (dev mode): the API answers camelCase, so a
 * project's own endpoints should too. A form body's fields keep the names their standard gives them (logout_token).
 */
export function namingWarnings(project: ProjectSpec | null): string[] {
  if (!project) return [];
  const warnings: string[] = [];
  const walk = (node: unknown, where: string) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, where);
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'application/x-www-form-urlencoded') continue;
      if (key === 'properties' && value && typeof value === 'object') {
        for (const name of Object.keys(value)) {
          if (CAMEL_CASE.test(name)) continue;
          const camel = /^[a-z_][a-z0-9_]*$/.test(name)
            ? `, ${name.replace(/_+([a-z0-9])/g, (_, c: string) => c.toUpperCase()).replaceAll('_', '')}`
            : '';
          warnings.push(`the project spec (openapi.yaml) names a JSON property ${name} (${where}): JSON names are camelCase${camel}`);
        }
      }
      walk(value, where);
    }
  };
  for (const [path, item] of Object.entries(project.paths)) {
    for (const [method, operation] of Object.entries(item)) walk(operation, `${method.toUpperCase()} ${path}`);
  }
  for (const [kind, entries] of Object.entries(project.components)) {
    for (const [name, entry] of Object.entries(entries ?? {})) walk(entry, `components.${kind}.${name}`);
  }
  return warnings;
}
