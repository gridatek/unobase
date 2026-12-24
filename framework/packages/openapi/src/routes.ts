import { readFileSync } from 'node:fs';

import type { Db } from '@unobase/core';
import type { Router } from '@unobase/core/internal';
import type { FunctionRegistry } from '@unobase/rpc';
import { parse } from 'yaml';

import { loadProjectSpec, mergeProjectSpec } from './project.ts';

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
/**
 * The API's document: the fixed spec, a path per exposed function, and the project spec's. With `allTypes` (unobase types,
 * docs/database/types.md), every table, view, composite type and enum of the project's schemas too, with the formats that
 * tell their values apart (openapi-functions.sql's $2).
 */
export async function openApiDocument(
  db: Db,
  functions: FunctionRegistry,
  backendSpec?: string,
  options: { allTypes?: boolean } = {},
): Promise<Document> {
  const document = fixedSpec();
  const project = backendSpec ? loadProjectSpec(backendSpec, document) : null;
  // Each exposed function with its methods (@method), the main one first, and whether it is @public, its @max-body-size-kb.
  const exposed = Object.fromEntries(
    [...(await functions.all()).values()]
      .sort((x, y) => x.name.localeCompare(y.name))
      .map((fn) => [
        fn.name,
        {
          methods: (fn.methods ?? ['POST']).map((m) => m.toLowerCase()),
          public: fn.public ?? false,
          maxBodySizeKb: fn.maxBodySizeKb,
        },
      ]),
  );
  const [row] = (await db.sql.unsafe(specFile('openapi-functions.sql'), [JSON.stringify(exposed), options.allTypes ?? false])) as unknown as [
    { document: string },
  ];
  const generated = JSON.parse(row.document) as { paths: Record<string, unknown>; schemas: Record<string, unknown> };

  document.paths = { ...document.paths, ...generated.paths };
  document.components = { ...document.components, schemas: { ...document.components?.schemas, ...generated.schemas } };
  if (project) mergeProjectSpec(document, project);
  return document;
}

/**
 * `GET /api/openapi.json` and `GET /api/docs` (Swagger UI). Registered in dev mode only, so otherwise the backend answers 404.
 * Built on every request: it always matches the current functions.
 */
export function openApiRoutes(app: Router, db: Db, functions: FunctionRegistry, backendSpec: string): void {
  app.get('/api/openapi.json', async (c) => c.json(await openApiDocument(db, functions, backendSpec)));
  app.get('/api/docs', (c) => c.html(specFile('swagger-ui.html')));
}
