import { ApiError, type Db } from '@unobase/core';
import { countCall, DOCS, errorBody, keyedCall, type Router, sqlOptions } from '@unobase/core/internal';

import { type Arguments, callFunction, type DatabaseError, jsonArguments } from './call.ts';
import { isVoid, RPC_METHODS, type RpcFunction } from './function.ts';
import type { FunctionRegistry } from './registry.ts';

/**
 * `POST /api/rpc/<name>`: calls the exposed SQL function `fn.<name>`; with `@method` in its comment, the methods it
 * lists (docs/get-started/backend.md, "Endpoints"): another one is a 405 naming them.
 *
 * The caller must be logged in (401), unless the comment says `@public`; not when nobody can be (`loginRequired` false).
 *
 * With `@rate-limit` in its comment, a user or a visitor makes so many calls at most (429), counted before the function runs.
 *
 * The body is a JSON object of named arguments, e.g. `{"project_name": "Website"}`; for GET, the query string
 * (`?n=2&tags=a&tags=b`). The call runs as the current user, whom `ub.user_id()` gives (null for an anonymous visitor):
 * the function says whose rows it answers, and the tables' policies apply too. PostgreSQL reads the values and writes the
 * result as JSON: numbers stay exact.
 *
 * Sent again with its `Idempotency-Key`, a call that changes data has the first one's answer, and the function doesn't run.
 *
 * A call runs `timeoutSeconds` at most (504), and as long as its caller waits for it.
 */
export function rpcRoutes(
  app: Router,
  registry: FunctionRegistry,
  db: Db,
  { loginRequired, checkResult, timeoutSeconds }: {
    loginRequired: boolean;
    checkResult: ((name: string, json: string) => Promise<void>) | undefined;
    timeoutSeconds: number;
  },
): void {
  /** The functions already said to write on GET or QUERY: each once, not at every request a crawler repeats. */
  const warned = new Set<string>();
  app.on([...RPC_METHODS], '/api/rpc/:name', async (c) => {
    const name = c.req.param('name');
    // HEAD is answered as GET, without its body.
    const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
    // A GET answer may be cached, an error too: never a user's by a shared cache, and apart by session.
    if (method === 'GET') {
      c.header('Vary', 'Cookie, Authorization', { append: true });
      if (c.get('user')) c.header('Cache-Control', 'private');
    }
    const fn = await registry.find(name);
    if (!fn) {
      throw ApiError.notFound(`Function not found: ${name}`);
    }
    c.route = `/api/rpc/${name}`; // an exposed function's, not a name anyone sent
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
    if (fn.rateLimit) await countCall(db.sql, c.state, `fn.${name}`, fn.rateLimit);
    // GET and QUERY only read: PostgreSQL doesn't stop a STABLE function from calling one that writes, a read-only
    // transaction does. A link on another site can't make the user's browser change data (the cookie is SameSite=Lax).
    const reading = method === 'GET' || method === 'QUERY';
    const maxBytes = fn.maxBodySizeKb === undefined ? undefined : fn.maxBodySizeKb * 1024;
    const args = method === 'GET' ? queryArguments(fn, new URL(c.req.url).searchParams) : jsonArguments(await c.req.text(maxBytes));

    const { signal } = c.req.raw;
    let result: string | null;
    try {
      result = await callFunction(
        (work) =>
          db.asUser(
            c.get('user')?.id ?? null,
            async (sql) => {
              if (reading) await sql`SET TRANSACTION READ ONLY`;
              return work(sql);
            },
            { ...sqlOptions(c), signal, timeoutSeconds, name: `fn.${name}` },
          ),
        fn,
        args,
        keyedCall(c.state, args.json),
      );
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
          `Unobase: fn.${name} (request ${c.state.requestId}) took more than ${time} (function-timeout-seconds): make it faster, or a background job (${DOCS}/features/jobs.md)`,
        );
        const late = new ApiError(504, 'timeout', `${name} took more than ${time}: it was stopped, and changed nothing`);
        late.logged = true;
        throw late;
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
