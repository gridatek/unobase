import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'yaml';

/**
 * The project's own spec (docs/openapi.md, "Custom endpoints"): `<UNOBASE_API_LOCATION>/openapi.yaml`, written by
 * hand, describing the project's routes. Checked when the backend starts and merged into `/openapi.json`, with the
 * same rules as ProjectSpec.java.
 */

export const PROJECT_SPEC_FILE = 'openapi.yaml';

/** Paths of the framework: a project's spec can't describe them. */
const RESERVED_PREFIXES = ['/auth', '/rpc', '/storage', '/realtime', '/actuator'];
const RESERVED_PATHS = ['/openapi.json', '/docs'];
const ALLOWED_KEYS = ['paths', 'components', 'tags'];
const ALLOWED_COMPONENTS = ['schemas', 'responses'];
const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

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
export function loadProjectSpec(location: string, framework: Document): ProjectSpec | null {
  const file = join(location, PROJECT_SPEC_FILE);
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
    else if (isReserved(path) || framework.paths?.[path] !== undefined) {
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
 * Warnings (dev mode, docs/openapi.md): routes of the project that the spec doesn't describe, and operations of the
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
    if (route.method === 'ALL' || route.path.includes('*') || isReserved(route.path)) continue;
    actual.set(`${route.method.toUpperCase()} ${shape(route.path)}`, `${route.method.toUpperCase()} ${route.path}`);
  }
  const warnings: string[] = [];
  for (const [key, route] of actual) {
    if (!described.has(key))
      warnings.push(`route ${route} is not described in the project spec (api/${PROJECT_SPEC_FILE})`);
  }
  for (const key of described) {
    if (!actual.has(key))
      warnings.push(`the project spec describes ${key.replaceAll('{}', '{…}')}, but no route answers it`);
  }
  return warnings;
}
