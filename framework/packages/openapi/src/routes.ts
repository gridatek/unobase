import { readFileSync } from 'node:fs';

import type { Db, FeatureContext } from '@unobase/core';
import { NO_SESSIONS } from '@unobase/core/internal';
import type { FunctionRegistry } from '@unobase/rpc';
import { parse } from 'yaml';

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
type Served = Pick<FeatureContext, 'features' | 'config' | 'authEndpoints' | 'sessions'>;

/** The API's document: the fixed spec (all of it, or what `served` has), and a path per exposed function. */
export async function openApiDocument(db: Db, functions: FunctionRegistry, served?: Served): Promise<Document> {
  const document = fixedSpec();
  if (served) {
    leaveOut(document, served);
    await addAuthEndpoints(document, served);
  }
  // Each exposed function with its methods (@method), the main one first, and whether it is @public, its @max-body-size-kb.
  const exposed = Object.fromEntries(
    [...(await functions.all()).values()]
      .sort((x, y) => x.name.localeCompare(y.name))
      .map((fn) => [
        fn.name,
        {
          methods: (fn.methods ?? ['POST']).map((m) => m.toLowerCase()),
          public: served?.sessions === NO_SESSIONS || fn.public === true,
          maxBodySizeKb: fn.maxBodySizeKb,
          rateLimit: fn.rateLimit && `${fn.rateLimit.max}/${fn.rateLimit.per}`,
        },
      ]),
  );
  const { paths, schemas } = await describe(db, exposed);
  document.paths = { ...document.paths, ...paths };
  document.components = { ...document.components, schemas: { ...document.components?.schemas, ...schemas } };
  return document;
}

/** What openapi-functions.sql says of the exposed functions, and of the types they use. */
async function describe(db: Db, exposed: object): Promise<{ paths: Record<string, unknown>; schemas: Record<string, unknown> }> {
  const [row] = (await db.sql.unsafe(specFile('openapi-functions.sql'), [JSON.stringify(exposed)])) as unknown as [{ document: string }];
  return JSON.parse(row.document);
}

/** The tags of the fixed spec that aren't a feature's: always there. */
const NOT_FEATURES = ['health', 'functions', 'docs'];

/** Leaves out the endpoints this backend doesn't have. */
function leaveOut(document: Document, { features, config }: Served): void {
  const isOn = (tag: string) => NOT_FEATURES.includes(tag) || features.has(tag);
  document.tags = document.tags!.filter(({ name }) => isOn(name));
  document.paths = Object.fromEntries(
    Object.entries(document.paths as Record<string, Record<string, Operation>>).filter(([, item]) =>
      Object.values(item).every(
        ({ tags = [], 'x-auth-mode': mode = config.auth.mode, 'x-login-server': loginServer = false }) =>
          tags.every(isOn) && mode === config.auth.mode && (!loginServer || config.auth.loginServer),
      ),
    ),
  );
}

/** Adds Better Auth's endpoints that the fixed spec doesn't have: its other ones, its plugins' and the project's own plugins'. */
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
  /** Only with `auth.login-server`. */
  'x-login-server'?: boolean;
}

/**
 * `GET /api/openapi.json` and `GET /api/docs` (Swagger UI). Registered in dev mode only, so otherwise the backend answers 404.
 * Built on every request: it always matches the current functions.
 */
export function openApiRoutes(served: FeatureContext): void {
  const { app, db, functions } = served;
  app.get('/api/openapi.json', async (c) => c.json(await openApiDocument(db, functions!, served)));
  app.get('/api/docs', (c) => c.html(specFile('swagger-ui.html')));
}
