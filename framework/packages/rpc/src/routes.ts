import { ApiError, type Db } from '@unobase/core';
import { DOCS, errorBody, type RouteInfo, type Router, sqlOptions } from '@unobase/core/internal';

import { argumentProblem, isVoid, querySql, readingSql, RPC_METHODS, type RpcArg, type RpcFunction } from './function.ts';
import type { FunctionRegistry } from './registry.ts';

/**
 * `POST /api/rpc/<name>`: calls the exposed SQL function `fn.<name>`; with `@method` in its comment, the methods it
 * lists (docs/get-started/backend.md, "Endpoints"): another one is a 405 naming them.
 *
 * The caller must be logged in (401), unless the comment says `@public`; not when nobody can be (`loginRequired` false).
 *
 * The body is a JSON object of named arguments, e.g. `{"project_name": "Website"}`; for GET, the query string
 * (`?n=2&tags=a&tags=b`). The call runs as the current user, whom `ub.user_id()` gives (null for an anonymous visitor):
 * the function says whose rows it answers, and the tables' policies apply too. PostgreSQL reads the values and writes the
 * result as JSON: numbers stay exact.
 *
 * A call runs `timeoutSeconds` at most (504), and as long as its caller waits for it.
 *
 * A project route on `/api/rpc/<name>`, for a method, replaces the function of that name for it (docs/contributing/architecture.md, "Where the logic
 * lives"): this route then lets it answer.
 */
export function rpcRoutes(
  app: Router,
  registry: FunctionRegistry,
  db: Db,
  { projectRoutes, loginRequired, checkResult, timeoutSeconds }: {
    projectRoutes: () => RouteInfo[];
    loginRequired: boolean;
    checkResult: ((name: string, json: string) => Promise<void>) | undefined;
    timeoutSeconds: number;
  },
): void {
  /** The functions already said to write on GET or QUERY: each once, not at every request a crawler repeats. */
  const warned = new Set<string>();
  app.on([...RPC_METHODS], '/api/rpc/:name', async (c, next) => {
    const name = c.req.param('name');
    // HEAD is answered as GET, without its body.
    const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
    // A GET answer may be cached, an error too: never a user's by a shared cache, and apart by session. One of a
    // function moved to code too, which may give its own Cache-Control.
    if (method === 'GET') {
      c.header('Vary', 'Cookie, Authorization', { append: true });
      if (c.get('user')) c.header('Cache-Control', 'private');
    }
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
    const { json, given } =
      method === 'GET' ? queryArguments(fn, new URL(c.req.url).searchParams) : bodyArguments(await c.req.text(maxBytes));
    const problem = argumentProblem(fn, given);
    if (problem) {
      throw ApiError.badRequest(problem.code, problem.message);
    }

    const { signal } = c.req.raw;
    const asCaller: AsCaller = (work) =>
      db.asUser(
        c.get('user')?.id ?? null,
        async (sql) => {
          if (reading) await sql`SET TRANSACTION READ ONLY`;
          return work(async (text, params) => (await sql.unsafe(text, params).values()) as unknown as unknown[][]);
        },
        { ...sqlOptions(c), signal, timeoutSeconds, name: `fn.${name}` },
      );
    const names = new Set(Object.keys(given));
    let result: string | null;
    try {
      // The body ($1) is in the SQL only when arguments are passed: PostgreSQL refuses a parameter it doesn't use.
      const rows = await asCaller((query) => query(querySql(fn, names), names.size > 0 ? [json] : []));
      result = isVoid(fn) || rows.length === 0 ? null : (rows[0]![0] as string | null);
    } catch (error) {
      // Nobody waits for the answer: PostgreSQL stopped the function, or it never started.
      if (signal.aborted) return c.body(null, 499);
      const e = error as DatabaseError;
      if (reading && e.code === '25006') {
        // A write in a read-only transaction.
        const others = methods.filter((m) => m !== 'GET' && m !== 'QUERY');
        // The client only sees the 405: the log says what to fix, in the function's comment, once.
        if (!warned.has(name)) {
          warned.add(name);
          console.warn(`Unobase: fn.${name} changes data, so it can't answer ${method}: remove get and query from its @method`);
        }
        return notAllowed(`${name} changes data: GET and QUERY only read; it answers ${allow(others) || 'nothing else'}`, others);
      }
      // 57014 from PostgreSQL's own check, not a function's RAISE: statement_timeout.
      if (e.code === '57014' && e.routine === 'ProcessInterrupts') {
        const time = `${timeoutSeconds} second${timeoutSeconds === 1 ? '' : 's'}`;
        console.warn(
          `Unobase: fn.${name} took more than ${time} (backend.function-timeout-seconds): make it faster, or a background job (${DOCS}/features/jobs.md)`,
        );
        throw new ApiError(504, 'timeout', `${name} took more than ${time}: it was stopped, and changed nothing`);
      }
      // Without a `where`, no function was running: the arguments, or the function's SQL as part of the call's.
      if (!e.where && e.code === '54001') {
        throw ApiError.badRequest('invalid_body', 'The request body is nested too deeply');
      }
      if (!e.where && /^2[23]/.test(e.code ?? '')) {
        const arg = await unreadable(asCaller, fn.args.filter((arg) => names.has(arg.name)), json, e);
        if (arg) e.message = `${arg.name}: ${e.message}`;
      }
      throw e;
    }
    if (!isVoid(fn)) await checkResult?.(name, result ?? 'null');

    if (isVoid(fn)) {
      return c.body(null, 204);
    }
    return c.body(result ?? 'null', 200, { 'Content-Type': 'application/json' });
  });
}

/** Runs queries as the caller, in a transaction, while the caller is there. */
type AsCaller = <T>(work: (query: (text: string, params: string[]) => Promise<unknown[][]>) => Promise<T>) => Promise<T>;

/** The argument whose value gives this error: PostgreSQL says what it can't read, not where it was. */
async function unreadable(asCaller: AsCaller, args: readonly RpcArg[], json: string, error: Error): Promise<RpcArg | undefined> {
  let read: RpcArg | undefined;
  try {
    await asCaller(async (query) => {
      // The body itself first: its error is no argument's.
      await query('SELECT CAST(CAST($1 AS text) AS jsonb) IS NULL', [json]);
      for (read of args) await query(readingSql(read), [json]);
    });
  } catch (failure) {
    if ((failure as Error).message === error.message) return read;
  }
  return undefined;
}

/** What a PostgreSQL error says of itself, as postgres.js gives it. */
type DatabaseError = Error & { code?: string; routine?: string; where?: string };

/** The arguments of a call: as they were sent, for PostgreSQL, and read, to check their names and JSON types. */
interface Arguments {
  json: string;
  given: Record<string, unknown>;
}

/** The arguments of a JSON body: an empty one is none. */
function bodyArguments(body: string): Arguments {
  const json = body.trim() === '' ? '{}' : body;
  let given: unknown;
  try {
    given = JSON.parse(json);
  } catch {
    throw ApiError.badRequest('invalid_input', 'invalid input syntax for type json');
  }
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    throw ApiError.badRequest('invalid_body', 'The request body must be a JSON object of named arguments');
  }
  return { json, given: given as Record<string, unknown> };
}

/** The arguments of GET, from the query string: a list from its repeated parameter. */
function queryArguments(fn: RpcFunction, params: URLSearchParams): Arguments {
  // fromEntries: any name is one of its own (`__proto__`).
  const given = Object.fromEntries(
    [...new Set(params.keys())].map((name) => {
      const all = params.getAll(name);
      if (fn.args.find((arg) => arg.name === name)?.value.element) {
        // An empty list: its name with no value (`?tags=`), which a query string can't say otherwise.
        return [name, all.length === 1 && all[0] === '' ? [] : all];
      }
      if (all.length > 1) throw ApiError.badRequest('invalid_input', `${name} must be given once`);
      return [name, all[0]];
    }),
  );
  return { json: JSON.stringify(given), given };
}
