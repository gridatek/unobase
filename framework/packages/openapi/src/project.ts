import { existsSync, readFileSync } from 'node:fs';

import { FRAMEWORK_PATHS } from '@unobase/core/internal';
import { parse } from 'yaml';

/**
 * The project's own spec (docs/database/openapi.md, "Custom endpoints"): the backend's `openapi.yaml` (`openapi.file`),
 * written by hand, describing its routes. Checked when the backend starts and merged into `/api/openapi.json`, with the
 * rules below.
 */

/**
 * `/api/rpc/<name>`: an RPC function moved to the backend's code (docs/contributing/architecture.md, "Where the logic lives"). The only
 * framework path a project's spec can describe: its route replaces the SQL function of that name.
 */
const RPC_OVERRIDE = /^\/api\/rpc\/([a-z_][a-z0-9_]*)$/;

/** The function name of an `/api/rpc/<name>` path a project's route may take over, or null. */
export function rpcOverrideName(path: string): string | null {
  return RPC_OVERRIDE.exec(path)?.[1] ?? null;
}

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

/** A path of the framework: a project's spec can't describe it (except `/api/rpc/<name>`, see above). */
function isReserved(path: string): boolean {
  return FRAMEWORK_PATHS.some((p) => path === p || path.startsWith(p + '/'));
}

/** A type of the database, as the document names it: `public.projects`. No schema of a spec has a dot. */
const DATABASE_TYPE = /^#\/components\/schemas\/([^/.]+\.[^/]+)$/;

/** The database's tables, views, composite types and enums the spec refers to: `public.projects`. */
export function databaseTypesOf(spec: ProjectSpec): string[] {
  return [...new Set(refs(spec).flatMap((ref) => DATABASE_TYPE.exec(ref)?.[1] ?? []))];
}

/** Refuses a type that the database doesn't have. `found`: the schemas made from it. */
export function checkDatabaseTypes(file: string, spec: ProjectSpec, found: Record<string, unknown>): void {
  const problems = databaseTypesOf(spec)
    .filter((name) => found[name] === undefined)
    .map((name) => `$ref "#/components/schemas/${name}" is no table, view, composite type or enum of the database`);
  if (problems.length > 0) throw new ProjectSpecError(file, problems);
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
      problems.push(`path "${path}" is the framework's (${FRAMEWORK_PATHS.join(', ')})`);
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
    // Checked once there is a database (checkDatabaseTypes).
    if (DATABASE_TYPE.test(ref)) continue;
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
 * An `/api/rpc/<name>` path describes one function, like the generated ones: operations of its methods, each tagged
 * `functions`, with the function's name as operationId for its main method, `<name>.<method>` for the others. The main
 * one may be missing: it stays in SQL.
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
  const main = operations.filter(([, op]) => op['operationId'] === name).map(([method]) => method);
  if (main.length > 1) problems.push(`path "${path}": ${main.join(' and ')} have the same operationId "${name}": only its main method`);
  for (const [method, op] of operations) {
    if (op['operationId'] !== name && op['operationId'] !== `${name}.${method}`) {
      problems.push(`path "${path}": ${method}: operationId must be "${name}" (its main method) or "${name}.${method}"`);
    }
    if (!Array.isArray(op['tags']) || !op['tags'].includes('functions')) {
      problems.push(`path "${path}": ${method}: tags must include "functions"`);
    }
  }
  return problems;
}

/**
 * Adds the project's paths, components and tags to the document (after the fixed spec and the functions). A function
 * keeps its methods that the project doesn't describe: they are still SQL's.
 */
export function mergeProjectSpec(document: Document, project: ProjectSpec): void {
  const paths = Object.entries(project.paths).map(([path, item]) => {
    const name = rpcOverrideName(path);
    const inSql = document.paths?.[path];
    if (!name || !isObject(inSql)) return [path, item];
    const takesName = Object.values(item).some((op) => isObject(op) && op['operationId'] === name);
    const others = Object.entries(inSql).map(([method, op]) => [
      method,
      takesName && isObject(op) && op['operationId'] === name ? { ...op, operationId: `${name}.${method}` } : op,
    ]);
    return [path, { ...Object.fromEntries(others), ...item }];
  });
  document.paths = { ...document.paths, ...Object.fromEntries(paths) };
  const components = (document.components ??= {});
  components['schemas'] = { ...components['schemas'], ...project.components.schemas };
  components['responses'] = { ...components['responses'], ...project.components.responses };
  if (project.tags.length > 0) document.tags = [...(document.tags ?? []), ...project.tags];
}

/** `/api/projects/{id}` and `/api/projects/:id` → `/api/projects/{}`. */
function shape(path: string): string {
  return path.replace(/\{[^}]+\}/g, '{}').replace(/:[^/]+/g, '{}');
}

/**
 * The routes of the project that the spec doesn't describe, but whose calls another description would check:
 * `/api/orders/export` next to a described `/api/orders/{id}`.
 */
export function ambiguousRoutes(
  project: ProjectSpec,
  routes: { method: string; path: string; pattern?: RegExp; middleware?: true; unlisted?: true }[],
): string[] {
  const operations = Object.entries(project.paths).flatMap(([path, item]) =>
    METHODS.filter((method) => isObject(item[method])).map((method) => ({ method: method.toUpperCase(), path })),
  );
  const problems: string[] = [];
  for (const route of routes) {
    // A route for many addresses (`*`, an expression): a description is of one of them.
    if (route.pattern || route.middleware || route.unlisted || /[*(]/.test(route.path.replace(/:\w+\([^/]*\)/g, ':x'))) continue;
    for (const { method, path } of operations) {
      if ((route.method !== 'ALL' && route.method !== method) || !covers(path, route.path)) continue;
      if (operations.some((other) => other.method === method && shape(other.path) === shape(route.path))) continue;
      problems.push(`describe ${method} ${route.path}: its calls would be checked as ${method} ${path}`);
    }
  }
  return problems;
}

/** Whether every address of a route is one of a described path: `/orders/{id}` covers `/orders/export`. */
function covers(described: string, route: string): boolean {
  const parts = described.toLowerCase().split('/');
  const of = route.toLowerCase().split('/');
  return (
    parts.length === of.length &&
    parts.every((part, i) => {
      if (/^\{[^}]+\}$/.test(part)) return true;
      if (!part.includes('{')) return part === of[i];
      const source = part.split(/\{[^}]+\}/).map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      return new RegExp(`^${source.join('.*')}$`).test(of[i]!);
    })
  );
}

/**
 * Warnings (dev mode, docs/database/openapi.md): routes of the project that the spec doesn't describe, and operations of the
 * spec without a route. `routes` are the app's routes; the framework's own paths are left out.
 */
export function compareRoutes(project: ProjectSpec | null, routes: { method: string; path: string; pattern?: RegExp }[]): string[] {
  const described = new Set<string>();
  for (const [path, item] of Object.entries(project?.paths ?? {})) {
    for (const method of Object.keys(item)) {
      if (METHODS.includes(method)) described.add(`${method.toUpperCase()} ${shape(path)}`);
    }
  }
  const actual = new Map<string, string>();
  for (const route of routes) {
    if (route.method === 'ALL' || route.pattern || route.path.includes('*')) continue;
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
