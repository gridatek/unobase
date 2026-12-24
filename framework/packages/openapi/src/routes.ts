import { readFileSync } from 'node:fs';

import type { Db, FeatureContext } from '@unobase/core';
import type { FunctionRegistry } from '@unobase/rpc';
import { parse } from 'yaml';

import { loadProjectSpec, mergeProjectSpec } from './project.ts';

/** This package's spec/ folder (docs/database/openapi.md), next to src/ (and dist/ in the npm package). */
const SPEC_DIR = new URL('../spec/', import.meta.url);

function specFile(name: string): string {
  return readFileSync(new URL(name, SPEC_DIR), 'utf8');
}

interface Document {
  paths?: Record<string, unknown>;
  components?: Record<string, Record<string, unknown> | undefined>;
  tags?: { name: string }[];
  [key: string]: unknown;
}

/** The framework's fixed spec, framework/packages/openapi/spec/openapi.yaml (a new copy each time: callers change it). */
export function fixedSpec(): Document {
  return parse(specFile('openapi.yaml')) as Document;
}

/** What a backend serves of the framework: its features, how its users log in, and Better Auth's endpoints. */
type Served = Pick<FeatureContext, 'features' | 'config' | 'authEndpoints'>;

/**
 * The API's document: the fixed spec (all of it, or what `served` has), a path per exposed function, and the project
 * spec's. With `allTypes` (unobase types, docs/database/types.md), every table, view, composite type and enum of the
 * project's schemas too, with the formats that tell their values apart (openapi-functions.sql's $2).
 */
export async function openApiDocument(
  db: Db,
  functions: FunctionRegistry,
  backendSpec?: string,
  options: { allTypes?: boolean; served?: Served } = {},
): Promise<Document> {
  const document = fixedSpec();
  const project = backendSpec ? loadProjectSpec(backendSpec, document) : null;
  if (options.served) {
    leaveOut(document, options.served);
    await addAuthEndpoints(document, options.served);
  }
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

/** The tags of the fixed spec that aren't a feature's: always there. */
const NOT_FEATURES = ['health', 'functions', 'docs'];

/** Leaves out the endpoints this backend doesn't have. Not their schemas: the project's own spec may refer to them. */
function leaveOut(document: Document, { features, config }: Served): void {
  const isOn = (tag: string) => NOT_FEATURES.includes(tag) || features.has(tag);
  document.tags = document.tags!.filter(({ name }) => isOn(name));
  document.paths = Object.fromEntries(
    Object.entries(document.paths as Record<string, Record<string, Operation>>).filter(([, item]) =>
      Object.values(item).every(
        ({ tags = [], 'x-auth-mode': mode = config.auth.mode }) => tags.every(isOn) && mode === config.auth.mode,
      ),
    ),
  );
}

/** Adds Better Auth's endpoints that the fixed spec doesn't have: its other ones, its plugins' and the project's. */
async function addAuthEndpoints(document: Document, { authEndpoints }: Served): Promise<void> {
  if (!authEndpoints) return;
  const { tags, paths, schemas } = await authEndpoints();
  document.tags = document.tags!.flatMap((tag) => (tag.name === 'auth' ? [tag, ...tags.map((name) => ({ name }))] : [tag]));
  // The fixed spec's first, and as it has them.
  document.paths = { ...document.paths, ...paths, ...document.paths };
  document.components = { ...document.components, schemas: { ...document.components?.schemas, ...schemas } };
}

/** An operation of a path, or its `parameters`, which have neither. */
interface Operation {
  tags?: string[];
  /** The only `auth.mode` that has it. */
  'x-auth-mode'?: string;
}

/**
 * `GET /api/openapi.json` and `GET /api/docs` (Swagger UI). Registered in dev mode only, so otherwise the backend answers 404.
 * Built on every request: it always matches the current functions.
 */
export function openApiRoutes(served: FeatureContext): void {
  const { app, db, functions, config } = served;
  app.get('/api/openapi.json', async (c) => c.json(await openApiDocument(db, functions!, config.api.spec, { served })));
  app.get('/api/docs', (c) => c.html(specFile('swagger-ui.html')));
}
