import { ApiError, type Db } from '@unobase/core';
import { errorBody, type RouteInfo, type Router, sqlOptions } from '@unobase/core/internal';

import { argumentProblem, isVoid, querySql, RPC_METHODS, type RpcFunction } from './function.ts';
import type { FunctionRegistry } from './registry.ts';

/**
 * `POST /api/rpc/<name>`: calls the exposed SQL function `fn.<name>`; with `@method` in its comment, the methods it
 * lists (docs/get-started/backend.md, "Endpoints"): another one is a 405 naming them.
 *
 * The caller must be logged in (401), unless the comment says `@public`; not when nobody can be (`loginRequired` false).
 *
 * The body is a JSON object of named arguments, e.g. `{"project_name": "Website"}`; for GET, the query string
 * (`?n=2&tags=a&tags=b`). The call runs as the current user, whom `ub.user_id()` gives (null for an anonymous visitor):
 * the function says whose rows it answers, and the tables' policies apply too. PostgreSQL parses the body and writes the result as JSON, so both
 * backends answer byte for byte the same.
 *
 * A project route on `/api/rpc/<name>`, for a method, replaces the function of that name for it (docs/contributing/architecture.md, "Where the logic
 * lives"): this route then lets it answer.
 */
export function rpcRoutes(
  app: Router,
  registry: FunctionRegistry,
  db: Db,
  { projectRoutes, loginRequired, checkResult }: {
    projectRoutes: () => RouteInfo[];
    loginRequired: boolean;
    checkResult: ((name: string, json: string) => Promise<void>) | undefined;
  },
): void {
  /** The functions already said to write on GET or QUERY: each once, not at every request a crawler repeats. */
  const warned = new Set<string>();
  app.on([...RPC_METHODS], '/api/rpc/:name', async (c, next) => {
    const name = c.req.param('name');
    // HEAD is answered as GET, without its body.
    const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
    if (projectRoutes().some((r) => (r.method === method || r.method === 'ALL') && r.path === `/api/rpc/${name}`)) {
      await next();
      return undefined;
    }
    const fn = await registry.find(name);
    if (!fn) {
      throw ApiError.notFound(`Function not found: ${name}`);
    }
    if (loginRequired && !fn.public && !c.get('user')) {
      throw ApiError.unauthorized();
    }
    const methods = fn.methods ?? ['POST'];
    const allow = (list: readonly string[]) => list.flatMap((m) => (m === 'GET' ? ['GET', 'HEAD'] : [m])).join(', ');
    const notAllowed = (message: string, list: readonly string[]) => {
      const response = errorBody(c, 405, 'method_not_allowed', message);
      response.headers.set('Allow', allow(list));
      return response;
    };
    if (!(methods as readonly string[]).includes(method)) return notAllowed(`${name} answers ${allow(methods)}`, methods);
    // GET and QUERY only read: PostgreSQL doesn't stop a STABLE function from calling one that writes, a read-only
    // transaction does. A link on another site can't make the user's browser change data (the cookie is SameSite=Lax).
    const reading = method === 'GET' || method === 'QUERY';
    const maxBytes = fn.maxBodySizeKb === undefined ? undefined : fn.maxBodySizeKb * 1024;
    const json = method === 'GET' ? queryArguments(fn, new URL(c.req.url).searchParams) : await bodyArguments(c.req.text(maxBytes));

    const call = db.asUser(
      c.get('user')?.id ?? null,
      async (sql) => {
        if (reading) await sql.unsafe('SET TRANSACTION READ ONLY');
        // PostgreSQL reads the argument names: invalid JSON fails here as invalid_input (22P02).
        const [{ keys }] = (await sql.unsafe(
          `SELECT CASE WHEN jsonb_typeof(b) = 'object' THEN ARRAY(SELECT jsonb_object_keys(b)) END AS keys
         FROM (SELECT CAST(CAST($1 AS text) AS jsonb) AS b) AS x`,
          [json],
        )) as unknown as [{ keys: string[] | null }];
        if (keys === null) {
          throw ApiError.badRequest('invalid_body', 'The request body must be a JSON object of named arguments');
        }
        const provided = new Set(keys);
        const problem = argumentProblem(fn, provided);
        if (problem) {
          throw ApiError.badRequest(problem.code, problem.message);
        }
        // The body ($1) appears in the SQL only when arguments are passed: PostgreSQL refuses an unused parameter
        // whose type it cannot infer.
        const params = provided.size > 0 ? [json] : [];
        const rows = (await sql.unsafe(querySql(fn, provided), params).values()) as unknown as unknown[][];
        return isVoid(fn) || rows.length === 0 ? null : (rows[0]![0] as string | null);
      },
      sqlOptions(c),
    );
    let result: string | null;
    try {
      result = await call;
    } catch (e) {
      // 25006: a write in a read-only transaction.
      if (!reading || (e as { code?: string }).code !== '25006') throw e;
      const others = methods.filter((m) => m !== 'GET' && m !== 'QUERY');
      // The client only sees the 405: the log says what to fix, in the function's comment, once.
      if (!warned.has(name)) {
        warned.add(name);
        console.warn(`Unobase: fn.${name} changes data, so it can't answer ${method}: remove get and query from its @method`);
      }
      return notAllowed(`${name} changes data: GET and QUERY only read; it answers ${allow(others) || 'nothing else'}`, others);
    }
    if (result !== null) await checkResult?.(name, result);

    // A GET answer may be cached: never a user's by a shared cache, and apart by session.
    const headers: Record<string, string> = method === 'GET' ? { Vary: 'Cookie, Authorization' } : {};
    if (method === 'GET' && c.get('user')) headers['Cache-Control'] = 'private';
    if (isVoid(fn)) {
      return c.body(null, 204, headers);
    }
    return c.body(result ?? 'null', 200, { ...headers, 'Content-Type': 'application/json' });
  });
}

/** The arguments of a JSON body: an empty one is none. */
async function bodyArguments(text: Promise<string>): Promise<string> {
  const body = await text;
  return body.trim() === '' ? '{}' : body;
}

/** The arguments of GET, from the query string, as JSON: an array argument from its repeated parameter. */
function queryArguments(fn: RpcFunction, params: URLSearchParams): string {
  const values: Record<string, string | string[] | null> = {};
  for (const key of new Set(params.keys())) {
    const arg = fn.args.find((a) => a.name === key);
    // An empty array: its name with no value (`?tags=`), which a query string can't say otherwise.
    const all = params.getAll(key);
    values[key] = arg?.type.endsWith('[]') ? (all.length === 1 && all[0] === '' ? [] : all) : params.get(key);
  }
  return JSON.stringify(values);
}
