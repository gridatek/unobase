import { existsSync, readFileSync } from 'node:fs';

import type { Hono } from 'hono';
import { parse } from 'yaml';

import type { UnobaseEnv } from '../context.ts';
import type { Db } from '../db.ts';
import type { FunctionRegistry } from '../rpc/registry.ts';
import { loadProjectSpec, mergeProjectSpec } from './project.ts';

/**
 * framework/spec: the same files as the Java backend (docs/openapi.md). The npm package has a copy in its own spec/
 * folder (tools/stage-packages.ts), next to src/ and dist/.
 */
const SPEC_DIR = [new URL('../../spec/', import.meta.url), new URL('../../../spec/', import.meta.url)].find((dir) =>
  existsSync(new URL('openapi.yaml', dir)),
)!;

function read(name: string): string {
  return readFileSync(new URL(name, SPEC_DIR), 'utf8');
}

interface Document {
  paths?: Record<string, unknown>;
  components?: Record<string, Record<string, unknown> | undefined>;
  tags?: unknown[];
  [key: string]: unknown;
}

/** The framework's fixed spec, framework/spec/openapi.yaml (a new copy each time: callers change it). */
export function fixedSpec(): Document {
  return parse(read('openapi.yaml')) as Document;
}

/**
 * The OpenAPI document: the framework's fixed spec (framework/spec/openapi.yaml), one path per exposed SQL function,
 * built by framework/spec/openapi-functions.sql, and the project's own spec (`<apiLocation>/openapi.yaml`, when it
 * exists). The Java backend builds the same document (OpenApiController.java).
 */
export async function openApiDocument(db: Db, functions: FunctionRegistry, apiLocation?: string): Promise<Document> {
  const document = fixedSpec();
  const project = apiLocation ? loadProjectSpec(apiLocation, document) : null;
  const names = [...(await functions.all()).keys()].sort();
  const [row] = (await db.sql.unsafe(read('openapi-functions.sql'), [JSON.stringify(names)])) as unknown as [
    { document: string },
  ];
  const generated = JSON.parse(row.document) as { paths: Record<string, unknown>; schemas: Record<string, unknown> };

  document.paths = { ...document.paths, ...generated.paths };
  document.components = { ...document.components, schemas: { ...document.components?.schemas, ...generated.schemas } };
  if (project) mergeProjectSpec(document, project);
  return document;
}

/**
 * `GET /openapi.json` and `GET /docs` (Swagger UI). Registered in dev mode only, so otherwise the backend answers 404.
 * Built on every request: it always matches the current functions.
 */
export function openApiRoutes(app: Hono<UnobaseEnv>, db: Db, functions: FunctionRegistry, apiLocation: string): void {
  app.get('/openapi.json', async (c) => c.json(await openApiDocument(db, functions, apiLocation)));
  app.get('/docs', (c) => c.html(read('swagger-ui.html')));
}
