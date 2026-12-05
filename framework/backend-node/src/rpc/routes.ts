import type { Hono } from 'hono';

import type { UnobaseEnv } from '../context.ts';
import type { Db } from '../db.ts';
import { ApiError } from '../errors.ts';
import { argumentProblem, isVoid, querySql } from './function.ts';
import type { FunctionRegistry } from './registry.ts';

/**
 * `POST /rpc/<name>`: calls the exposed SQL function `public.<name>` (RpcController.java).
 *
 * The body is a JSON object of named arguments, e.g. `{"project_name": "Website"}`. The call runs as the current user
 * (`authenticated`) or `anon`, so RLS applies. PostgreSQL parses the body and writes the result as JSON, so both
 * backends answer byte for byte the same.
 *
 * A project route on `POST /rpc/<name>` replaces the function of that name (docs/architecture.md, "Where the logic
 * lives"): this route then lets it answer, as Spring picks the more specific route in the Java backend.
 */
export function rpcRoutes(app: Hono<UnobaseEnv>, registry: FunctionRegistry, db: Db): void {
  app.post('/rpc/:name', async (c, next) => {
    const name = c.req.param('name');
    if (app.routes.some((r) => r.method === 'POST' && r.path === `/rpc/${name}`)) {
      await next();
      return undefined;
    }
    const fn = await registry.find(name);
    if (!fn) {
      throw ApiError.notFound(`Function not found: ${name}`);
    }
    const text = await c.req.text();
    const json = text.trim() === '' ? '{}' : text;

    const result = await db.asUser(c.get('user')?.id ?? null, async (sql) => {
      // PostgreSQL reads the argument names: invalid JSON fails here as invalid_input (22P02), like Java.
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
    });

    if (isVoid(fn)) {
      return c.body(null, 204);
    }
    return c.body(result ?? 'null', 200, { 'Content-Type': 'application/json' });
  });
}
