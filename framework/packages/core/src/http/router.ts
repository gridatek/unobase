import { Context, withContextHeaders } from './context.ts';

/** Calls the next matching middleware or route. */
type Next = () => Promise<void>;

/**
 * A route or middleware: returns a response, or calls `next()` (middleware, or a route that lets the next one answer).
 */
export type Handler = (c: Context, next: Next) => Response | void | Promise<Response | void>;

/** A route of an app: its method (`GET`…, or `ALL` for middleware) and path pattern. */
export interface RouteInfo {
  method: string;
  path: string;
  /** A route given as a regular expression: `path` is only its text. */
  pattern?: RegExp;
  /** Stands for routes an adapter can't list (those of another Express app, mounted in the project's). */
  unlisted?: true;
  /** Runs before the routes it matches, and isn't one. */
  middleware?: true;
}

interface Entry {
  /** Null: every method (middleware). */
  method: string | null;
  path: string;
  match: (path: string) => Record<string, string> | null;
  handler: Handler;
}

/**
 * The framework's routes, on the web's standard `Request` and `Response`, so that they run in any Node framework
 * (docs/get-started/backend.md, "Frameworks"). Patterns: `/api/storage/files/:id` (one segment), `/api/auth/*` (a prefix), `*` (all).
 *
 * Every matching middleware and route runs in the order they were added: each calls `next()` to go on. When none
 * answers, the request is the project's: {@link dispatch} returns null and the adapter hands it to the project's app.
 */
export class Router {
  readonly #entries: Entry[] = [];

  /** Middleware: on every path, or on a pattern. */
  use(pathOrHandler: string | Handler, ...handlers: Handler[]): this {
    if (typeof pathOrHandler === 'string') this.#add(null, pathOrHandler, handlers);
    else this.#add(null, '*', [pathOrHandler, ...handlers]);
    return this;
  }

  /** `GET` (and `HEAD`) routes. */
  get(path: string, ...handlers: Handler[]): this {
    return this.#add('GET', path, handlers);
  }

  post(path: string, ...handlers: Handler[]): this {
    return this.#add('POST', path, handlers);
  }

  delete(path: string, ...handlers: Handler[]): this {
    return this.#add('DELETE', path, handlers);
  }

  /** Routes for several methods. */
  on(methods: readonly string[], path: string, ...handlers: Handler[]): this {
    for (const method of methods) this.#add(method.toUpperCase(), path, handlers);
    return this;
  }

  /** The routes added (middleware as `ALL`). */
  get routes(): RouteInfo[] {
    return this.#entries.map((entry) => ({ method: entry.method ?? 'ALL', path: entry.path }));
  }

  /** Whether one of the routes (not a middleware) answers a request of this method, or of any for `ALL`, at this path. */
  answers(method: string, path: string): boolean {
    return this.#entries.some((entry) => entry.method !== null && (method === 'ALL' || entry.method === method) && entry.match(path));
  }

  #add(method: string | null, path: string, handlers: Handler[]): this {
    const match = matcher(path);
    for (const handler of handlers) this.#entries.push({ method, path, match, handler });
    return this;
  }

  /**
   * Runs the matching middleware and routes. The response (errors made into responses by `onError`, so that the
   * middleware before still sees them); or null when none answered: the project's request.
   */
  async dispatch(c: Context, onError: (e: unknown, c: Context) => Response): Promise<Response | null> {
    const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
    const entries = this.#entries.filter((entry) => entry.method === null || entry.method === method);
    let passed = false;

    const run = async (index: number): Promise<void> => {
      let entry: Entry | undefined;
      let params: Record<string, string> | null = null;
      for (; index < entries.length; index++) {
        params = entries[index]!.match(c.req.path);
        if (params) {
          entry = entries[index];
          break;
        }
      }
      if (!entry) {
        passed = true;
        return;
      }
      let called = false;
      const next: Next = async () => {
        if (called) throw new Error('Unobase: next() called twice');
        called = true;
        await run(index + 1);
      };
      if (entry.method !== null) c.route = entry.path;
      try {
        c.req.params = params!;
        const response = await entry.handler(c, next);
        if (response) c.res = withContextHeaders(response, c.headers);
      } catch (e) {
        c.res = withContextHeaders(onError(e, c), c.headers);
      }
    };

    await run(0);
    return passed && !c.res ? null : (c.res ?? null);
  }
}

/** The parameters of a path for a pattern, or null when it doesn't match. */
function matcher(pattern: string): (path: string) => Record<string, string> | null {
  if (pattern === '*' || pattern === '/*') return () => ({});
  if (pattern.endsWith('/*')) {
    const prefix = pattern.slice(0, -2);
    return (path) => (path === prefix || path.startsWith(`${prefix}/`) ? {} : null);
  }
  const parts = pattern.split('/');
  if (!parts.some((part) => part.startsWith(':'))) return (path) => (path === pattern ? {} : null);
  return (path) => {
    const segments = path.split('/');
    if (segments.length !== parts.length) return null;
    const params: Record<string, string> = {};
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const segment = segments[i]!;
      if (part.startsWith(':')) {
        if (segment === '') return null;
        try {
          params[part.slice(1)] = decodeURIComponent(segment);
        } catch {
          return null;
        }
      } else if (part !== segment) {
        return null;
      }
    }
    return params;
  };
}
