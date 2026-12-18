import { readFileSync } from 'node:fs';

import type { Db, Sql } from '@unobase/core';
import type { Router } from '@unobase/core/internal';
import type { FunctionRegistry } from '@unobase/rpc';
import { parse } from 'yaml';

import { loadProjectSpec, mergeProjectSpec } from './project.ts';
import type { ApiDocument } from './types.ts';

/** This package's spec/ folder (docs/database/openapi.md), next to src/ (and dist/ in the npm package). */
const SPEC_DIR = new URL('../spec/', import.meta.url);

export function specFile(name: string): string {
  return readFileSync(new URL(name, SPEC_DIR), 'utf8');
}

interface Document {
  paths?: Record<string, unknown>;
  components?: Record<string, Record<string, unknown> | undefined>;
  tags?: unknown[];
  [key: string]: unknown;
}

/** The framework's fixed spec, framework/packages/openapi/spec/openapi.yaml (a new copy each time: callers change it). */
export function fixedSpec(): Document {
  return parse(specFile('openapi.yaml')) as Document;
}

/**
 * The OpenAPI document: the framework's fixed spec (framework/packages/openapi/spec/openapi.yaml), one path per exposed SQL function,
 * built by framework/packages/openapi/spec/openapi-functions.sql, and the backend's own spec (its `openapi.yaml`, when it
 * exists).
 */
export async function openApiDocument(db: Db, functions: FunctionRegistry, backendSpec?: string): Promise<Document> {
  const document = fixedSpec();
  const project = backendSpec ? loadProjectSpec(backendSpec, document) : null;
  // Each exposed function with its methods (@method), the main one first.
  const exposed = Object.fromEntries(
    [...(await functions.all()).values()]
      .sort((x, y) => x.name.localeCompare(y.name))
      .map((fn) => [fn.name, (fn.methods ?? ['POST']).map((m) => m.toLowerCase())]),
  );
  const [row] = (await db.sql.unsafe(specFile('openapi-functions.sql'), [JSON.stringify(exposed), false])) as unknown as [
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
export function openApiRoutes(app: Router, db: Db, functions: FunctionRegistry, backendSpec: string): void {
  app.get('/openapi.json', async (c) => c.json(await openApiDocument(db, functions, backendSpec)));
  app.get('/docs', (c) => c.html(specFile('swagger-ui.html')));
}

/**
 * The project's types for its backend (`unobase db-types`, docs/get-started/backend.md): every table, view, composite
 * type and enum of its schemas, as the spec describes them (openapi-functions.sql, with no function), not the framework's.
 */
export async function databaseTypes(sql: Sql): Promise<ApiDocument> {
  const [row] = (await sql.unsafe(specFile('openapi-functions.sql'), ['{}', true])) as unknown as [{ document: string }];
  const generated = JSON.parse(row.document) as { schemas: Record<string, unknown> };
  return { paths: {}, components: { schemas: generated.schemas } } as ApiDocument;
}
