import { ConfigError } from './config.ts';
import type { RouteInfo } from './http/router.ts';

/**
 * The project's routes open without a login (`publicRoutes` of `createUnobase`, docs/get-started/backend.md, "Who may
 * call"). Every other one needs a login. Whatever is unclear stays closed.
 */

/** The framework's paths, and what is under them: all in `/api`, the rest of which is the project's. */
export const FRAMEWORK_PATHS: readonly string[] = [
  ...['/api/auth', '/api/rpc', '/api/storage', '/api/realtime', '/api/push', '/api/admin'],
  ...['/api/health', '/api/openapi.json', '/api/docs'],
];

/** Whether a path is the framework's: no route of the project answers visitors there. */
export const isFrameworks = (path: string): boolean => FRAMEWORK_PATHS.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

const isParameter = (segment: string): boolean => /^:\w+$/.test(segment);
const isPlain = (segment: string): boolean => /^[\w.~%-]*$/.test(segment);

/** Refuses what can't be a route of the project, before anything starts. */
export function checkPublicRoutes(publicRoutes: unknown): void {
  if (publicRoutes === undefined) return;
  if (!Array.isArray(publicRoutes) || !publicRoutes.every((path) => typeof path === 'string')) {
    throw new ConfigError(["publicRoutes: a list of paths, such as ['/api/webhook']"]);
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

/** Refuses a route on an address the framework answers (`answers`: a SQL function's, `/api/health`…): it would never run. */
export function checkOwnPaths(routes: readonly RouteInfo[], answers: (method: string, path: string) => boolean): void {
  const problems = routes
    .filter((route) => isRoute(route) && isFrameworks(route.path) && answers(route.method, route.path))
    .map(({ method, path }) => `your route ${method} ${path} would never run: the framework answers there. Give it another path`);
  if (problems.length > 0) throw new ConfigError(problems);
}

/** Refuses a path no route of the project has: a typo, or a route since renamed. Once its routes are known. */
export function checkPublicRoutesExist(publicRoutes: readonly string[], routes: readonly RouteInfo[]): void {
  // Routes the adapter can't list (another Express app's): the path may be one of them.
  if (routes.some((route) => route.unlisted)) return;
  const paths = [...new Set(routes.filter((route) => !route.pattern).map((route) => route.path).filter((path) => !path.includes('*')))];
  const problems = publicRoutes
    .filter((path) => !paths.includes(path))
    .map((path) => `publicRoutes: "${path}" is no route of this backend (its routes: ${paths.join(', ') || 'none'})`);
  if (problems.length > 0) throw new ConfigError(problems);
}

/** Refuses a listed path another route always answers too: it would never be open, and the log would say it is. */
export function checkPublicRoutesOpen(publicRoutes: readonly string[], routes: readonly RouteInfo[]): void {
  const problems: string[] = [];
  for (const listed of routes.filter((route) => publicRoutes.includes(route.path))) {
    const addresses = ['any-value', '12', 'A_b.c~3'].map((value) => listed.path.replace(/:\w+/g, value));
    const other = routes.find(
      (route) =>
        !publicRoutes.includes(route.path) &&
        isRoute(route) &&
        (route.method === 'ALL' || route.method === listed.method) &&
        addresses.every((address) => mayMatch(route, address)),
    );
    if (other) {
      problems.push(
        `publicRoutes: "${listed.path}" would stay closed: ${other.method} ${other.path} answers it too, and needs a login. Give that route a path of its own`,
      );
    }
  }
  if (problems.length > 0) throw new ConfigError(problems);
}

/** A request: its method, its path (as `URL` cleans it), and the address as it was sent, when the adapter knows it. */
export interface Asked {
  method: string;
  path: string;
  sent?: string;
}

/**
 * Whether visitors may make the request: a route of the list matches its path, and no other route of the project may
 * answer it (which of the two does is the framework's choice, so both must be listed).
 */
export function isPublicRoute(
  { method, path, sent }: Asked,
  publicRoutes: readonly string[],
  routes: () => readonly RouteInfo[],
): boolean {
  if (isFrameworks(path) || !publicRoutes.some((route) => matches(route, path))) return false;
  // `/shop/./tea`: checked here as /shop/tea, but Express and Fastify route the address sent.
  if (sent !== undefined && sent.split('?')[0] !== path) return false;
  // HEAD is answered by the GET route.
  const methods = method === 'HEAD' ? ['ALL', 'HEAD', 'GET'] : ['ALL', method];
  return routes().every(
    (route) =>
      publicRoutes.includes(route.path) ||
      !isRoute(route) ||
      !methods.includes(route.method) ||
      !mayMatch(route, path),
  );
}

const isRoute = (route: RouteInfo): boolean => !route.middleware && !route.unlisted;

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
function mayMatch(route: RouteInfo, path: string): boolean {
  // Without `g` and `y`, with which an expression remembers where it stopped.
  if (route.pattern) return new RegExp(route.pattern, route.pattern.flags.replace(/[gy]/g, '')).test(path);
  const parts = normalParts(route.path);
  const segments = normalParts(path);
  for (const [i, part] of parts.entries()) {
    // A pattern of the framework's own (`{…}`, `*`, an optional part): after its plain start, it may match anything.
    if (!isPlain(part) && !isParameter(part)) return (segments[i] ?? '').startsWith(plainStart(part));
    if (segments[i] === undefined || (part !== segments[i] && !isParameter(part))) return false;
  }
  return parts.length === segments.length;
}

/** What every address of a pattern starts with: `page` for `pages?`, as the `?` makes the `s` optional. */
const plainStart = (part: string): string => /^[\w.~%-]*?(?=[\w.~%-]?[?*]|[^\w.~%-])/.exec(part)?.[0] ?? '';

/** The parts of a path, each decoded after the split: an encoded slash (`a%2Fb`) is inside one part. */
function normalParts(path: string): string[] {
  return path
    .replace(/\/+$/, '')
    .split('/')
    .map((part) => {
      try {
        return decodeURIComponent(part).toLowerCase();
      } catch {
        return part.toLowerCase(); // not an encoding: as it is
      }
    });
}
