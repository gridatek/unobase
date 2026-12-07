/**
 * `unobase new backend` (docs/cli.md): a project's backend, generated once in the framework of the developer's
 * choice, with the Unobase pieces it needs (docs/architecture.md, "The backend"). Then it's the developer's code: the
 * framework updates the packages, never these files. `unobase create` uses it for the new project's backend.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

import { at, catalogFile, updateYaml, versionSpec } from './catalog.ts';
import { NPM, projectPackageManager, unobaseCommand, versionOf } from './package-manager.ts';
import { CliError, type Project } from './project.ts';
import { type NewProject, pascal, port, VERSION } from './template.ts';

/** The backend frameworks a backend can be generated for, each with its adapter ({@link ADAPTERS}). */
export const FRAMEWORKS = ['hono', 'express', 'fastify', 'nestjs'] as const;
export type Framework = (typeof FRAMEWORKS)[number];

/** The adapter of each framework, `@unobase/<adapter>`: NestJS runs on Express, and uses Express's. */
export const ADAPTERS = {
  hono: 'hono',
  express: 'express',
  fastify: 'fastify',
  nestjs: 'express',
} as const satisfies Record<Framework, string>;

/**
 * The libraries each @unobase package uses, at the versions we test with. The packages take them as peer dependencies
 * (`>=` these versions): the backend's package.json lists them, so their versions are the builder's to choose
 * (security fixes, the same versions as other projects; docs/backend.md, "Versions").
 */
export const LIBRARIES: Record<string, Record<string, string>> = {
  core: { postgres: '4.2.0' },
  auth: {
    'better-auth': '1.7.29',
    '@better-auth/oauth-provider': '1.7.29',
    '@better-auth/passkey': '1.7.29',
    jose: '6.3.0',
    'kysely-postgres-js': '5.1.0',
  },
  storage: { aws4fetch: '1.0.20' },
  realtime: { ws: '8.23.1' },
  email: { nodemailer: '10.6.3' },
  openapi: { yaml: '2.9.1' },
  hono: { '@hono/node-server': '2.1.11', hono: '4.13.23' },
  express: { express: '5.3.0' },
  fastify: { fastify: '5.12.8' },
};

/**
 * What a framework needs besides its adapter's libraries, at the versions we test with. NestJS: Nest itself, and SWC,
 * which compiles its decorators as Node loads the backend's files (the generated src/decorators.ts).
 */
export const FRAMEWORK_LIBRARIES: Partial<Record<Framework, Record<string, string>>> = {
  nestjs: {
    '@nestjs/common': '12.6.3',
    '@nestjs/core': '12.6.3',
    '@nestjs/platform-express': '12.6.3',
    '@swc/core': '1.16.30',
    'reflect-metadata': '0.2.2',
    rxjs: '7.8.2',
  },
};

/** Types for the typecheck, for a framework without its own. */
export const FRAMEWORK_TYPES: Partial<Record<Framework, Record<string, string>>> = {
  express: { '@types/express': '^5.0.6' },
  nestjs: { '@types/express': '^5.0.6' },
};

/**
 * The libraries of these @unobase packages, and of the framework, for the backend's package.json: `^` the tested
 * versions, sorted.
 */
export function libraries(packages: string[], framework?: Framework): [string, string][] {
  const all = new Map<string, string>();
  for (const versions of [...packages.map((name) => LIBRARIES[name]), framework && FRAMEWORK_LIBRARIES[framework]]) {
    for (const [library, version] of Object.entries(versions ?? {})) all.set(library, `^${version}`);
  }
  return [...all].sort(([a], [b]) => a.localeCompare(b));
}

/**
 * The versions a standalone project's root package.json has for a backend: its @unobase packages (`^` this release) and
 * their libraries (`^` the tested versions), types for the typecheck. The backend lists them at `*` (docs/backend.md,
 * "Versions").
 */
export function projectVersions(choice: Pick<BackendChoice, 'framework' | 'pieces'>): {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
} {
  const packages = backendPackages(choice);
  return {
    dependencies: Object.fromEntries([
      ...packages.map((name) => [`@unobase/${name}`, `^${VERSION}`]),
      ...libraries(packages, choice.framework),
    ]),
    devDependencies: { ...FRAMEWORK_TYPES[choice.framework] },
  };
}

/** Adds what's missing of `wanted` to `current`, sorted: a version already there is the builder's, kept. */
export function withVersions(
  current: Record<string, string> = {},
  wanted: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(Object.entries({ ...wanted, ...current }).sort(([a], [b]) => a.localeCompare(b)));
}

/** The display name of a framework. */
export const FRAMEWORK_NAMES: Record<Framework, string> = {
  hono: 'Hono',
  express: 'Express',
  fastify: 'Fastify',
  nestjs: 'NestJS',
};

/** The @unobase packages of a backend: core, the pieces, the framework's adapter. */
export function backendPackages({ framework, pieces }: Pick<BackendChoice, 'framework' | 'pieces'>): string[] {
  return ['core', ...pieces, ADAPTERS[framework]];
}

/** The pieces, each an npm package `@unobase/<piece>` (with @unobase/core), in the order the backend runs them. */
export const PIECES = ['auth', 'rpc', 'storage', 'realtime', 'jobs', 'email', 'openapi', 'admin'] as const;
export type PieceName = (typeof PIECES)[number];

/** What a piece needs in the backend too. */
const NEEDS: Partial<Record<PieceName, PieceName[]>> = { email: ['jobs'], openapi: ['rpc'] };

/** What to generate: the framework, the pieces, and the folder (in the project). */
export interface BackendChoice {
  framework: Framework;
  pieces: PieceName[];
  dir: string;
}

export const DEFAULT_BACKEND: BackendChoice = { framework: 'hono', pieces: [...PIECES], dir: 'backend' };

const DIR = /^[a-z][a-z0-9-]{0,40}$/;

/** The choice from the command's options: `--framework`, `--with a,b` (or `all`, the default), `--dir`. */
export function backendChoice(options: { framework?: string; with?: string; dir?: string }): BackendChoice {
  const framework = options.framework ?? DEFAULT_BACKEND.framework;
  if (!(FRAMEWORKS as readonly string[]).includes(framework)) {
    throw new CliError(`Unknown framework: ${framework}. Supported: ${FRAMEWORKS.join(', ')}`);
  }
  const dir = options.dir ?? DEFAULT_BACKEND.dir;
  if (!DIR.test(dir) || ['db', 'node_modules'].includes(dir)) {
    throw new CliError(`--dir must be a folder name of lowercase letters, digits and dashes (not db): ${dir}`);
  }
  return { framework: framework as Framework, pieces: parsePieces(options.with), dir };
}

/** `auth,rpc` → the pieces in their order; `all` or nothing → every piece; `none` → none. */
export function parsePieces(value: string | undefined): PieceName[] {
  if (value === undefined || value.trim() === 'all') return [...PIECES];
  if (value.trim() === 'none') return [];
  const asked = value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const unknown = asked.filter((s) => !(PIECES as readonly string[]).includes(s));
  if (unknown.length > 0) {
    throw new CliError(`Unknown piece(s): ${unknown.join(', ')}. The pieces: ${PIECES.join(', ')} (or all, none)`);
  }
  for (const piece of asked as PieceName[]) {
    for (const needed of NEEDS[piece] ?? []) {
      if (!asked.includes(needed)) throw new CliError(`The ${piece} piece needs the ${needed} piece: add it to --with`);
    }
  }
  return PIECES.filter((piece) => asked.includes(piece));
}

/** The backend's files, by path relative to the project folder. */
export function backendFiles(p: NewProject, choice: BackendChoice = DEFAULT_BACKEND): Record<string, string> {
  const { dir, framework, pieces } = choice;
  const packages = backendPackages(choice);
  // Everything it uses at `*` (npm: the root package.json has the versions), or at `catalog:` (pnpm, Yarn: their
  // catalog has them): one of each for every backend (src/catalog.ts). In the repository, the @unobase packages are its
  // workspaces.
  const spec = versionSpec(p.packageManager);
  const star = (names: string[]) => names.map((name) => [name, spec]);
  const types = FRAMEWORK_TYPES[framework];
  return {
    [`${dir}/package.json`]:
      JSON.stringify(
        {
          name: backendName(p, dir),
          version: '0.0.0',
          private: true,
          description: `The ${p.name} backend: ${FRAMEWORK_NAMES[framework]} with the Unobase pieces it uses, plus the project's own routes.`,
          type: 'module',
          engines: { node: '>=26' },
          dependencies: Object.fromEntries([
            ...star(packages.map((name) => `@unobase/${name}`)),
            ...star(libraries(packages, framework).map(([name]) => name)),
          ]),
          ...(types ? { devDependencies: Object.fromEntries(star(Object.keys(types))) } : {}),
        },
        null,
        2,
      ) + '\n',
    [`${dir}/tsconfig.json`]: framework === 'nestjs' ? NEST_TSCONFIG : TSCONFIG,
    [`${dir}/openapi.yaml`]: BACKEND_SPEC,
    [`${dir}/src/main.ts`]: backendMain(p, framework, pieces),
    ...(framework === 'nestjs' ? nestFiles(dir) : {}),
    ...(p.layout === 'repository' ? repositoryFiles(p, choice) : standaloneFiles(p, choice)),
  };
}

/** The backend's own spec: its custom endpoints, empty to start with (docs/openapi.md, "Custom endpoints"). */
const BACKEND_SPEC = `# This backend's own endpoints (docs/openapi.md, "Custom endpoints"): describe them here, API first, then write them
# in src/. The SQL functions in the public schema are documented automatically.
paths: {}
`;

/** The npm and Nx name of the backend: `<project>-backend`, or `<project>-<dir>`. */
const backendName = (p: NewProject, dir: string) => `${p.name}-${dir}`;

/** The Nx name of the project's database (db/, in this repository): `<project>-db`. Its backends depend on it. */
export const dbProjectName = (p: Pick<NewProject, 'name'>) => `${p.name}-db`;

const TSCONFIG = `{
  "compilerOptions": {
    "target": "esnext",
    "lib": ["esnext"],
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "types": ["node"],
    "strict": true,
    "noImplicitOverride": true,
    "noImplicitReturns": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "skipLibCheck": true,
    // Node runs the .ts files directly (type stripping): only erasable syntax, no output.
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true
  },
  "include": ["src/**/*.ts"]
}
`;

/**
 * NestJS: decorators, and parameter properties in constructors (dependency injection), which Node's type stripping
 * doesn't run. src/decorators.ts compiles them with SWC; main.ts itself stays erasable.
 */
const NEST_TSCONFIG = TSCONFIG.replace(
  `    // Node runs the .ts files directly (type stripping): only erasable syntax, no output.
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "erasableSyntaxOnly": true,`,
  `    // Node runs the .ts files directly, no output: main.ts by type stripping, the files it imports after
    // ./decorators.ts compiled by SWC (decorators, and the types Nest's dependency injection reads).
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,`,
);

/** A NestJS backend's own files: the hook that compiles its decorators, and its module. */
function nestFiles(dir: string): Record<string, string> {
  return {
    [`${dir}/src/decorators.ts`]: `/**
 * NestJS's decorators, and the types its dependency injection reads (emitDecoratorMetadata), compiled by SWC as Node
 * loads the backend's TypeScript files: no build step. Node's own type stripping runs main.ts and this file; the files
 * main.ts imports after this one come through here. Generated once by \`unobase new backend\`: this file is yours.
 */
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

import { transformSync } from '@swc/core';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !url.endsWith('.ts') || url.includes('/node_modules/')) {
      return nextLoad(url, context);
    }
    const filename = fileURLToPath(url);
    const { code } = transformSync(readFileSync(filename, 'utf8'), {
      filename,
      sourceMaps: 'inline',
      module: { type: 'es6' },
      jsc: {
        target: 'es2024',
        keepClassNames: true,
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});
`,
    [`${dir}/src/app.module.ts`]: `/**
 * The project's NestJS module: its controllers answer the project's own routes, after the framework's (main.ts).
 * Generated once by \`unobase new backend\`: this file is yours.
 */
import { Module } from '@nestjs/common';

// E.g., with requireUser from @unobase/express (and Controller, Get, Req from @nestjs/common, the type Request from
// express):
//   @Controller('custom')
//   export class HelloController {
//     @Get('hello')
//     hello(@Req() req: Request) {
//       return { hello: requireUser(req).email };
//     }
//   }
// then @Module({ controllers: [HelloController] }).
@Module({ controllers: [] })
export class AppModule {}
`,
  };
}

/** What the generated main.ts says and does in each framework. */
interface FrameworkTemplate {
  /** Imports of the framework itself. */
  imports: string[];
  /** The app, with the adapter's middleware first. */
  app: string[];
  /** A project route, as an example: with a logged-in user, or without. None: the project's routes are elsewhere. */
  example?: (withUser: boolean) => string;
}

const TEMPLATES: Record<Framework, FrameworkTemplate> = {
  hono: {
    imports: [`import { Hono } from 'hono';`],
    app: [`const app = new Hono();`, `app.use(unobase(backend));`],
    example: (withUser) =>
      withUser
        ? `app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));`
        : `app.get('/custom/hello', (c) => c.json({ hello: 'world' }));`,
  },
  express: {
    imports: [`import express from 'express';`],
    app: [
      `const app = express();`,
      `app.use(unobase(backend));`,
      `// After it: the framework's routes read their own bodies.`,
      `app.use(express.json());`,
    ],
    example: (withUser) =>
      withUser
        ? `app.get('/custom/hello', (req, res) => { res.json({ hello: requireUser(req).email }); });`
        : `app.get('/custom/hello', (req, res) => { res.json({ hello: 'world' }); });`,
  },
  fastify: {
    imports: [`import Fastify from 'fastify';`],
    app: [`const app = Fastify();`, `await app.register(unobase(backend));`],
    example: (withUser) =>
      withUser
        ? `app.get('/custom/hello', async (request) => ({ hello: requireUser(request).email }));`
        : `app.get('/custom/hello', async () => ({ hello: 'world' }));`,
  },
  nestjs: {
    imports: [
      `import { NestFactory } from '@nestjs/core';`,
      `import 'reflect-metadata';`,
      ``,
      `// From here on, SWC compiles the backend's files: NestJS's decorators (./decorators.ts).`,
      `import './decorators.ts';`,
    ],
    app: [
      `const { AppModule } = await import('./app.module.ts');`,
      `const app = await NestFactory.create(AppModule);`,
      `app.use(unobase(backend));`,
    ],
  },
};

function backendMain(p: NewProject, framework: Framework, pieces: PieceName[]): string {
  const has = (piece: PieceName) => pieces.includes(piece);
  const template = TEMPLATES[framework];
  const adapter = ADAPTERS[framework];
  const defaults = [
    `UB_BACKEND_PORT: '${port(p, 1)}',`,
    `UB_DB_HOST: 'localhost',`,
    `UB_DB_PORT: '${port(p, 2)}',`,
    `UB_DB_NAME: '${p.id}',`,
    `UB_DB_APP_USER: '${p.id}_app',`,
    `UB_DB_APP_PASSWORD: '${p.id}_app_local',`,
    `UB_ENV: 'local',`,
    `UB_DB_LOCATION: resolve(import.meta.dirname, '../../db'),`,
    `// This backend's own endpoints, described in its spec (docs/openapi.md, "Custom endpoints").`,
    `UB_OPENAPI_FILE: resolve(import.meta.dirname, '../openapi.yaml'),`,
    `// Your frontend, for the links in emails (docs/authentication.md).`,
    `UB_APP_URL: 'http://localhost:${port(p, 0)}',`,
    ...(has('auth')
      ? [
          `// Signs the session cookie (docs/better-auth.md): local only, like ../infra/.env.example.`,
          `UB_AUTH_SECRET: '${p.id}_local_auth_secret_not_for_production',`,
        ]
      : []),
    ...(has('email')
      ? [
          `// Mailpit from Docker Compose (docs/email.md).`,
          `UB_SMTP_HOST: 'localhost',`,
          `UB_SMTP_PORT: '${port(p, 6)}',`,
          `UB_SMTP_SECURITY: 'none',`,
          `UB_EMAIL_FROM: '${pascal(p.name)} <no-reply@${p.name}.localhost>',`,
        ]
      : []),
  ];
  const imports = pieces.map((piece) => `import { ${piece} } from '@unobase/${piece}';`);
  const jobs = has('jobs')
    ? `\n// Job handlers (docs/jobs.md): backend.jobs!.handle('kind', async (job) => { … });\n`
    : '';
  return `/**
 * The ${p.name} backend: ${FRAMEWORK_NAMES[framework]}, with the Unobase pieces it uses, plus the project's own routes
 * (docs/backend.md). Pieces: ${pieces.join(', ') || 'none'}. Each is an npm package, @unobase/<piece>: add or remove one
 * here and in package.json. Generated once by \`unobase new backend\`: this file is yours. Run: ${unobaseCommand(p.packageManager)} dev
 */
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/${adapter}';
${imports.join('\n')}${imports.length > 0 ? '\n' : ''}${template.imports.join('\n')}

const backend = await createBackend({
  // Local defaults (.env has the same values). Environment variables win.
  defaults: {
${defaults.map((line) => `    ${line}`).join('\n')}
  },

  pieces: [${pieces.map((piece) => `${piece}()`).join(', ')}],
});

// The framework's routes (/auth, /rpc…) answer through unobase(backend), first; then this backend's own, described in
// ../openapi.yaml (docs/openapi.md, "Custom endpoints")${
    template.example
      ? `. E.g., with requireUser from @unobase/${adapter}:
//   ${template.example(has('auth'))}`
      : ': the controllers of ./app.module.ts.'
  }
${template.app.join('\n')}
${jobs}
await serve(app, backend);
`;
}

/**
 * The image's dependencies stage, and the lines of the final one that copy them: with the project's package manager
 * and its lockfile, only the backend's production dependencies.
 */
function standaloneDependencies(p: NewProject, dir: string): { stage: string; copy: string } {
  if (p.packageManager.name === 'pnpm') {
    return {
      stage: `FROM node:26-alpine AS deps
WORKDIR /app
# The project's pnpm (packageManager in package.json): Node 26 has no corepack.
RUN npm install --global pnpm@${versionOf('pnpm', p.packageManager.version)} --no-audit --no-fund
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY ${dir}/package.json ${dir}/package.json
RUN pnpm install --frozen-lockfile --prod --filter ${backendName(p, dir)}`,
      // pnpm's layout: the packages in node_modules/.pnpm, the backend's node_modules links to them.
      copy: `COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/${dir}/node_modules ${dir}/node_modules`,
    };
  }
  if (p.packageManager.name === 'yarn') {
    return {
      stage: `FROM node:26-alpine AS deps
WORKDIR /app
# The project's Yarn (packageManager in package.json), from npm: Node 26 has no corepack.
RUN npm install --global @yarnpkg/cli-dist@${versionOf('yarn', p.packageManager.version)} --no-audit --no-fund
COPY package.json yarn.lock .yarnrc.yml ./
COPY ${dir}/package.json ${dir}/package.json
# Only the backend's production dependencies, from yarn.lock. Yarn may put them all in the root's node_modules.
RUN yarn workspaces focus ${backendName(p, dir)} --production && mkdir -p ${dir}/node_modules`,
      copy: `COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/${dir}/node_modules ${dir}/node_modules`,
    };
  }
  return {
    stage: `FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY ${dir}/package.json ${dir}/package.json
RUN npm ci --omit=dev --workspace ${backendName(p, dir)} --no-audit --no-fund`,
    copy: 'COPY --from=deps /app/node_modules node_modules',
  };
}

/** Standalone: an image built from the project folder, with the packages from npm. */
function standaloneFiles(p: NewProject, { dir }: BackendChoice): Record<string, string> {
  const dependencies = standaloneDependencies(p, dir);
  return {
    [`${dir}/Dockerfile`]: `# Build context: the project folder (see infra/compose.yaml). Node runs the backend's TypeScript files directly (type
# stripping) and the @unobase packages' JavaScript: no build step, only production dependencies.

${dependencies.stage}

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
${dependencies.copy}
COPY ${dir}/package.json ${dir}/package.json
COPY ${dir}/src ${dir}/src
COPY ${dir}/openapi.yaml ${dir}/openapi.yaml
COPY db db
${IMAGE_END(`${dir}/src/main.ts`)}`,
    '.dockerignore': '**/node_modules\n**/.env\n',
  };
}

/** The end of every backend image: a fixed user, the settings that differ in the image, the health check. */
const IMAGE_END = (main: string) => `# A fixed user id (10001), the owner of the storage volume (docs/backend.md).
RUN addgroup -S -g 10001 app && adduser -S -D -H -u 10001 -G app app \\
    && mkdir -p /app/data/storage && chown -R app:app /app/data
ENV UB_DEV_MODE=false \\
    UB_BACKEND_PORT=8080 \\
    UB_DB_LOCATION=/app/db \\
    UB_STORAGE_LOCAL_PATH=/app/data/storage
USER app
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=3s --start-period=10s --retries=40 \\
    CMD wget -qO- http://127.0.0.1:8080/actuator/health >/dev/null || exit 1
CMD ["node", "${main}"]
`;

/**
 * The Dockerfile's lines that copy the framework's packages from the repository: their package.json for `npm ci`
 * (`deps`), or their sources (`app`), with the framework's SQL and spec.
 */
export function frameworkCopies(packages: string[], stage: 'deps' | 'app'): string {
  const lines = packages.flatMap((name) =>
    stage === 'deps'
      ? [`COPY framework/packages/${name}/package.json framework/packages/${name}/package.json`]
      : [
          `COPY framework/packages/${name}/package.json framework/packages/${name}/package.json`,
          `COPY framework/packages/${name}/src framework/packages/${name}/src`,
        ],
  );
  if (stage === 'app') {
    if (packages.includes('core')) lines.push('COPY framework/packages/core/sql framework/packages/core/sql');
    if (packages.includes('openapi'))
      lines.push('COPY framework/packages/openapi/spec framework/packages/openapi/spec');
  }
  return lines.join('\n');
}

/** In the repository: an Nx project, and an image built from the repository root with the framework's sources. */
function repositoryFiles(p: NewProject, choice: BackendChoice): Record<string, string> {
  const { dir } = choice;
  const path = `projects/${p.name}/${dir}`;
  const packages = backendPackages(choice);
  return {
    [`${dir}/project.json`]:
      JSON.stringify(
        {
          name: backendName(p, dir),
          $schema: '../../../node_modules/nx/schemas/project-schema.json',
          projectType: 'application',
          sourceRoot: `${path}/src`,
          tags: [`project:${p.name}`, 'type:backend'],
          // The framework's packages it uses, and the project's database (its SQL: migrations, functions, policies).
          implicitDependencies: [...packages, dbProjectName(p)],
          targets: {
            serve: {
              executor: 'nx:run-commands',
              continuous: true,
              options: { command: 'node --watch src/main.ts', cwd: path, env: { UB_DEV_MODE: 'true' } },
            },
            typecheck: {
              executor: 'nx:run-commands',
              cache: true,
              inputs: ['default', '^default'],
              options: { command: 'tsc -p tsconfig.json', cwd: path },
            },
          },
        },
        null,
        2,
      ) + '\n',
    [`${dir}/Dockerfile`]: `# Build context: repository root (see projects/${p.name}/infra/compose.yaml).
# Node runs the TypeScript files directly (type stripping): no build step, only production dependencies.

FROM node:26-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json .npmrc ./
${frameworkCopies(packages, 'deps')}
COPY ${path}/package.json ${path}/package.json
RUN npm ci --omit=dev --workspace ${backendName(p, dir)} --no-audit --no-fund

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
# Same layout as the workspace: node_modules/@unobase/<package> links to framework/packages/<package>.
COPY --from=deps /workspace/node_modules node_modules
${frameworkCopies(packages, 'app')}
COPY ${path}/package.json ${path}/package.json
COPY ${path}/src ${path}/src
COPY ${path}/openapi.yaml ${path}/openapi.yaml
COPY projects/${p.name}/db db
${IMAGE_END(`${path}/src/main.ts`)}`,
  };
}

export interface NewBackendResult {
  /** The backend's folder, absolute. */
  dir: string;
  /** Other files changed: the npm workspaces, unobase.json. */
  changed: string[];
}

/**
 * Generates a backend in an existing project (`unobase new backend`). Its folder must not exist. The project's
 * name, database and ports come from its infra/.env.
 */
export function newBackend(project: Project, choice: BackendChoice, repositoryRoot: string | null): NewBackendResult {
  const target = join(project.dir, choice.dir);
  if (existsSync(target)) throw new CliError(`${choice.dir}/ already exists in ${project.dir}`);
  const dbPort = Number(project.env['UB_DB_PORT']);
  const id = project.env['UB_DB_NAME'];
  if (!id || !(dbPort >= 10102))
    throw new CliError(`UB_DB_NAME and UB_DB_PORT must be set in ${join(project.infra, '.env')}`);
  const inRepository =
    repositoryRoot !== null &&
    relative(repositoryRoot, project.dir).split(sep).join('/') === `projects/${project.name}`;
  const p: NewProject = {
    name: project.name,
    id,
    number: Math.floor((dbPort - 10000) / 100),
    layout: inRepository ? 'repository' : 'standalone',
    packageManager: inRepository ? NPM : projectPackageManager(project.dir),
  };
  // The package manager links the packages of the workspaces: the repository's, or the project's own. The project's
  // package.json also has the versions of what its backends use.
  const workspacesFile = inRepository ? join(repositoryRoot, 'package.json') : join(project.dir, 'package.json');
  if (!existsSync(workspacesFile)) {
    throw new CliError(`${workspacesFile} is missing: the backend is one of its workspaces (unobase create writes it)`);
  }
  const files = backendFiles(p, choice);
  delete files['.dockerignore'];
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(project.dir, path)), { recursive: true });
    writeFileSync(join(project.dir, path), content);
  }
  const changed: string[] = [];
  const before = readFileSync(workspacesFile, 'utf8');
  const pkg = JSON.parse(before) as {
    workspaces?: string[];
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const workspace = inRepository ? `projects/${project.name}/${choice.dir}` : choice.dir;
  // pnpm's workspaces are in pnpm-workspace.yaml, npm's and Yarn's in package.json.
  if (p.packageManager.name !== 'pnpm' && !(pkg.workspaces ?? []).includes(workspace)) {
    pkg.workspaces = [...(pkg.workspaces ?? []), workspace];
  }
  // The repository's root has every library already (a unit test checks it). A project's gets what the backend uses
  // and it lacks: the versions (npm), or `catalog:` and the versions in the catalog (pnpm, Yarn: src/catalog.ts).
  const catalog = catalogFile(p.packageManager);
  if (!inRepository) {
    const versions = projectVersions(choice);
    const spec = (wanted: Record<string, string>) => (catalog ? at(wanted, 'catalog:') : wanted);
    pkg.dependencies = withVersions(pkg.dependencies, spec(versions.dependencies));
    if (Object.keys(versions.devDependencies).length > 0) {
      pkg.devDependencies = withVersions(pkg.devDependencies, spec(versions.devDependencies));
    }
    if (
      catalog &&
      updateYaml(project.dir, catalog, {
        ...(p.packageManager.name === 'pnpm' ? { workspace } : {}),
        catalog: { ...versions.dependencies, ...versions.devDependencies },
      })
    ) {
      changed.push(relative(process.cwd(), join(project.dir, catalog)));
    }
  }
  const after = JSON.stringify(pkg, null, 2) + '\n';
  if (after !== before) {
    writeFileSync(workspacesFile, after);
    changed.push(relative(process.cwd(), workspacesFile) || 'package.json');
  }
  // `unobase dev` runs the backend of unobase.json, `backend/` by default.
  if (choice.dir !== DEFAULT_BACKEND.dir) {
    const settingsFile = join(project.dir, 'unobase.json');
    const settings = existsSync(settingsFile) ? (JSON.parse(readFileSync(settingsFile, 'utf8')) as object) : {};
    writeFileSync(settingsFile, JSON.stringify({ ...settings, backend: choice.dir }, null, 2) + '\n');
    changed.push(relative(process.cwd(), settingsFile) || 'unobase.json');
  }
  return { dir: target, changed };
}
