import { readFileSync } from 'node:fs';

import type { Hono } from 'hono';
import { parse } from 'yaml';

import type { UnobaseEnv } from '../context.ts';
import type { Db } from '../db.ts';
import type { FunctionRegistry } from '../rpc/registry.ts';

/** framework/spec: the same files as the Java backend (docs/openapi.md). */
const SPEC_DIR = new URL('../../../spec/', import.meta.url);

function read(name: string): string {
  return readFileSync(new URL(name, SPEC_DIR), 'utf8');
}

interface Document {
  paths?: Record<string, unknown>;
  components?: { schemas?: Record<string, unknown> };
  [key: string]: unknown;
}

/**
 * The OpenAPI document: the framework's fixed spec (framework/spec/openapi.yaml) plus one path per exposed SQL
 * function, built by framework/spec/openapi-functions.sql, which the Java backend runs too (OpenApiController.java).
 */
export async function openApiDocument(db: Db, functions: FunctionRegistry): Promise<Document> {
  const document = parse(read('openapi.yaml')) as Document;
  const names = [...(await functions.all()).keys()].sort();
  const [row] = (await db.sql.unsafe(read('openapi-functions.sql'), [JSON.stringify(names)])) as unknown as [
    { document: string },
  ];
  const generated = JSON.parse(row.document) as { paths: Record<string, unknown>; schemas: Record<string, unknown> };

  document.paths = { ...document.paths, ...generated.paths };
  document.components = { ...document.components, schemas: { ...document.components?.schemas, ...generated.schemas } };
  return document;
}

/**
 * `GET /openapi.json` and `GET /docs` (Swagger UI). Registered in dev mode only, so prod mode answers 404.
 * Built on every request: it always matches the current functions.
 */
export function openApiRoutes(app: Hono<UnobaseEnv>, db: Db, functions: FunctionRegistry): void {
  app.get('/openapi.json', async (c) => c.json(await openApiDocument(db, functions)));
  app.get('/docs', (c) => c.html(read('swagger-ui.html')));
}
