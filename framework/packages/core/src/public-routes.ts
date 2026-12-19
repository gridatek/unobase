import { ConfigError } from './config.ts';
import type { RouteInfo } from './http/router.ts';

/**
 * The project's routes open without a login (`publicRoutes` of `createBackend`, docs/get-started/backend.md, "Who may
 * call"). Every other one needs a login. Whatever is unclear stays closed.
 */

/** The framework's paths: never the project's to open. `/rpc/<name>` may be: a SQL function moved to code. */
const FRAMEWORK = ['/auth', '/rpc', '/storage', '/realtime', '/actuator', '/admin', '/openapi.json', '/docs'];
const RPC_FUNCTION = /^\/rpc\/[^/]+$/;

/** Whether a path is the framework's: no route of the project answers visitors there. */
export const isFrameworks = (path: string): boolean =>
  !RPC_FUNCTION.test(path) && FRAMEWORK.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

const isParameter = (segment: string): boolean => /^:\w+$/.test(segment);
const isPlain = (segment: string): boolean => /^[\w.~%-]*$/.test(segment);

/** Refuses what can't be a route of the project, before anything starts. */
export function checkPublicRoutes(publicRoutes: unknown): void {
  if (publicRoutes === undefined) return;
  if (!Array.isArray(publicRoutes) || !publicRoutes.every((path) => typeof path === 'string')) {
    throw new ConfigError(["publicRoutes: a list of paths, such as ['/custom/webhook']"]);
  }
  const problems: string[] = [];
  for (const path of publicRoutes as string[]) {
    const at = `publicRoutes: "${path}"`;
    if (!path.startsWith('/')) problems.push(`${at}: a path starts with /`);
    else if (isFrameworks(path)) problems.push(`${at} is a path of the framework`);
    else if (!path.split('/').every((segment) => isPlain(segment) || isParameter(segment))) {
      problems.push(`${at}: write each route, with :name for a part that varies`);
    }
  }
  if (problems.length > 0) throw new ConfigError(problems);
}

/** Refuses a path no route of the project has: a typo, or a route since renamed. Once its routes are known. */
export function checkPublicRoutesExist(publicRoutes: readonly string[], routes: readonly RouteInfo[]): void {
  // Routes the adapter can't list (an express.Router): the path may be one of them.
  if (routes.some((route) => route.unlisted)) return;
  const paths = [...new Set(routes.map((route) => route.path).filter((path) => !path.includes('*')))];
  const problems = publicRoutes
    .filter((path) => !paths.includes(path))
    .map((path) => `publicRoutes: "${path}" is no route of this backend (its routes: ${paths.join(', ') || 'none'})`);
  if (problems.length > 0) throw new ConfigError(problems);
}

/**
 * Whether visitors may call the path: a route of the list matches it, and so does no other route of the project (which
 * of the two answers is the framework's choice, so both must be listed).
 */
export function isPublicRoute(path: string, publicRoutes: readonly string[], routes: () => readonly RouteInfo[]): boolean {
  if (isFrameworks(path) || !publicRoutes.some((route) => matches(route, path))) return false;
  return routes().every((route) => publicRoutes.includes(route.path) || isMiddleware(route) || !mayMatch(route.path, path));
}

const isMiddleware = (route: RouteInfo): boolean => route.method === 'ALL' && route.path.includes('*');

/** The path, written as the route is (no other case, encoding or last slash). */
function matches(route: string, path: string): boolean {
  const parts = route.split('/');
  const segments = path.split('/');
  return (
    parts.length === segments.length &&
    parts.every((part, i) => (isParameter(part) ? segments[i] !== '' : part === segments[i]))
  );
}

/** Whether a route could answer the path, as any of the frameworks reads it: more than it does, never less. */
function mayMatch(route: string, path: string): boolean {
  const parts = normal(route).split('/');
  const segments = normal(path).split('/');
  for (const [i, part] of parts.entries()) {
    // A pattern of the framework's own (`{…}`, `*`, an optional part): it may match anything from here.
    if (!isPlain(part) && !isParameter(part)) return true;
    if (segments[i] === undefined || (part !== segments[i] && !isParameter(part))) return false;
  }
  return parts.length === segments.length;
}

function normal(path: string): string {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // not an encoding: as it is
  }
  return decoded.toLowerCase().replace(/\/+$/, '');
}
