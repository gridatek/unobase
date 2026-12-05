/**
 * `unobase create <name>` (docs/cli.md): a new project, backend only. The frontend is the developer's, with the
 * TypeScript client. Two layouts:
 * - in the Unobase repository: projects/<name>, with the next free port block, built with the repository's framework;
 * - anywhere else (standalone): <name>/, its own repository, using @unobase/server from npm.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CliError, parseEnv, workspaceRoot } from './project.ts';

export type Backend = 'node' | 'java';
export type Layout = 'repository' | 'standalone';

/** This package's folder: src/ in this repository, dist/ in the npm package, both one level down. */
const PACKAGE_DIR = new URL('..', import.meta.url);

/** The version of @unobase/cli, and of @unobase/server (released together): a standalone project depends on it. */
export const VERSION = (JSON.parse(readFileSync(new URL('package.json', PACKAGE_DIR), 'utf8')) as { version: string })
  .version;

const DOCS = 'https://github.com/klagrida/unobase/blob/main/docs';

/**
 * The framework's SQL a new project starts with, copied from the demo (where CI tests it), renumbered: the demo's
 * own migrations sit between them there. The project owns these files from then on (docs/authentication.md).
 */
export const STARTER_SQL: [from: string, to: string][] = [
  ['callbacks/beforeMigrate.sql', 'callbacks/beforeMigrate.sql'],
  ['callbacks/afterMigrate.sql', 'callbacks/afterMigrate.sql'],
  ['migrations/V1__create_auth.sql', 'migrations/V1__create_auth.sql'],
  ['migrations/V2__create_storage.sql', 'migrations/V2__create_storage.sql'],
  ['migrations/V8__storage_public_files.sql', 'migrations/V3__storage_public_files.sql'],
  ['migrations/V5__create_realtime.sql', 'migrations/V4__create_realtime.sql'],
  ['migrations/V6__create_jobs.sql', 'migrations/V5__create_jobs.sql'],
  ['migrations/V11__create_email.sql', 'migrations/V6__create_email.sql'],
  ['migrations/V12__auth_email_verification.sql', 'migrations/V7__auth_email_verification.sql'],
  ['migrations/V13__create_user_roles.sql', 'migrations/V8__create_user_roles.sql'],
  ['functions/R__1_010_auth_user_id.sql', 'functions/R__1_010_auth_user_id.sql'],
  ['functions/R__1_011_auth_roles.sql', 'functions/R__1_011_auth_roles.sql'],
  ['functions/R__1_015_realtime_publish.sql', 'functions/R__1_015_realtime_publish.sql'],
  ['functions/R__1_016_jobs.sql', 'functions/R__1_016_jobs.sql'],
  ['functions/R__1_017_jobs_schedules.sql', 'functions/R__1_017_jobs_schedules.sql'],
  ['functions/R__1_018_storage_public_files.sql', 'functions/R__1_018_storage_public_files.sql'],
  ['functions/R__1_019_email.sql', 'functions/R__1_019_email.sql'],
  ['functions/R__1_025_auth_emails.sql', 'functions/R__1_025_auth_emails.sql'],
];

/** Everything about the new project that its files depend on. */
export interface NewProject {
  /** Folder and Compose name, e.g. `my-shop`. */
  name: string;
  /** For PostgreSQL names (database, accounts, bucket): `my_shop`. */
  id: string;
  /** Its number: ports 10000 + 100 × number + 0…99. */
  number: number;
  backend: Backend;
  /** The Java package, e.g. `com.example.myshop`. */
  javaPackage: string;
  layout: Layout;
}

const NAME = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;

export function newProject(
  name: string,
  number: number,
  backend: Backend,
  javaPackage?: string,
  layout: Layout = 'repository',
): NewProject {
  if (!NAME.test(name) || name.includes('--')) {
    throw new CliError(
      `The project name must be 2 to 32 lowercase letters, digits and single dashes, starting with a letter: ${name}`,
    );
  }
  if (backend !== 'node' && backend !== 'java') {
    throw new CliError(`--backend must be node or java, got: ${backend}`);
  }
  const pkg = javaPackage ?? `com.example.${name.replaceAll('-', '')}`;
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(pkg)) {
    throw new CliError(`--package must be a Java package such as com.example.shop, got: ${pkg}`);
  }
  if (layout === 'standalone' && backend === 'java') {
    throw new CliError(
      'A standalone project has a Node backend for now: the Java backend needs the Spring starter on Maven Central, ' +
        'not published yet. Use --backend node, or create it inside the Unobase repository.',
    );
  }
  return { name, id: name.replaceAll('-', '_'), number, backend, javaPackage: pkg, layout };
}

/**
 * The next free project number: one more than the highest used by projects/* (read from the ports of their
 * .env.example, as the demo's 10102 is number 1).
 */
export function nextProjectNumber(projectsDir: string): number {
  let max = 0;
  if (existsSync(projectsDir)) {
    for (const entry of readdirSync(projectsDir)) {
      const example = join(projectsDir, entry, '.env.example');
      if (!existsSync(example)) continue;
      const port = Number(parseEnv(readFileSync(example, 'utf8'))['UB_DB_PORT']);
      if (port >= 10100) max = Math.max(max, Math.floor((port - 10000) / 100));
    }
  }
  if (max >= 554) throw new CliError('No port block left (the last one is 65400-65499).');
  return max + 1;
}

const port = (p: NewProject, offset: number) => 10000 + p.number * 100 + offset;
const pascal = (name: string) => name.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());

/** The project's files, by path relative to its folder (the starter SQL is copied separately). */
export function projectFiles(p: NewProject): Record<string, string> {
  const files: Record<string, string> = {
    '.env.example': envExample(p),
    'compose.yaml': compose(p),
    'unobase.json': JSON.stringify({ backend: p.backend }, null, 2) + '\n',
    ...(p.layout === 'repository'
      ? { 'project.json': nxProject(p) }
      : { 'package.json': rootPackage(p), '.gitignore': 'node_modules/\ndist/\n.env\n' }),
    'README.md': readme(p),
    'api/openapi.yaml': API_SPEC,
    'db/functions/R__1_030_realtime_authorize.sql': REALTIME_AUTHORIZE,
    'db/policies/.gitkeep': '',
    'db/seeds/shared/.gitkeep': '',
    'db/seeds/local/.gitkeep': '',
    'db/seeds/staging/.gitkeep': '',
    'db/seeds/production/.gitkeep': '',
  };
  return { ...files, ...(p.backend === 'node' ? nodeBackend(p) : javaBackend(p)) };
}

export interface CreateResult {
  dir: string;
  project: NewProject;
  /** Repository files changed so the new backend builds: the npm workspaces, or the Maven modules. */
  changed: string[];
}

/** Creates projects/<name> in the repository at `root`. */
export function createProject(root: string, name: string, backend: Backend, javaPackage?: string): CreateResult {
  const projectsDir = join(root, 'projects');
  const dir = join(projectsDir, name);
  if (existsSync(dir)) throw new CliError(`projects/${name} already exists.`);
  const project = newProject(name, nextProjectNumber(projectsDir), backend, javaPackage);
  writeProject(dir, project, starterSql(root));
  return { dir, project, changed: [backend === 'node' ? addWorkspace(root, name) : addModule(root, name)] };
}

/**
 * Creates <name>/ in `parent`: a project in its own repository, using @unobase/server from npm. Port block 1
 * (10100-10199), as nothing tells which blocks the developer's other projects use; .env changes them.
 */
export function createStandalone(parent: string, name: string, backend: Backend): CreateResult {
  const dir = join(parent, name);
  if (existsSync(dir)) throw new CliError(`${name} already exists.`);
  const project = newProject(name, 1, backend, undefined, 'standalone');
  writeProject(dir, project, starterSql(null));
  return { dir, project, changed: [] };
}

function writeProject(dir: string, project: NewProject, starter: (to: string) => string): void {
  for (const [, to] of STARTER_SQL) {
    mkdirSync(dirname(join(dir, 'db', to)), { recursive: true });
    copyFileSync(starter(to), join(dir, 'db', to));
  }
  const files = projectFiles(project);
  // The local .env, like .env.example (gitignored: secrets go there).
  files['.env'] = files['.env.example']!;
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/**
 * Where each starter SQL file is (by its name in the new project): the npm package has them in starter/db
 * (tools/stage-packages.ts), already renamed; in this repository they are the demo's, at `root` (the repository's
 * root, or the one this command runs from).
 */
function starterSql(root: string | null): (to: string) => string {
  const packaged = new URL('starter/db/', PACKAGE_DIR);
  if (existsSync(packaged)) return (to) => join(fileURLToPath(packaged), to);
  const demo = join(root ?? workspaceRoot(fileURLToPath(PACKAGE_DIR)) ?? '', 'projects', 'demo', 'db');
  if (!existsSync(demo)) throw new CliError(`The starter SQL comes from projects/demo/db, which is missing.`);
  const from = new Map(STARTER_SQL.map(([source, to]) => [to, source]));
  return (to) => join(demo, from.get(to)!);
}

/** Adds projects/<name>/backend-node to the root package.json's npm workspaces (it links @unobase/server). */
function addWorkspace(root: string, name: string): string {
  const file = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8')) as { workspaces?: string[] };
  const workspace = `projects/${name}/backend-node`;
  pkg.workspaces = [...(pkg.workspaces ?? []).filter((w) => w !== workspace), workspace];
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
  return 'package.json';
}

/** Adds projects/<name>/backend to the root pom.xml's modules (it builds with the framework's starter). */
function addModule(root: string, name: string): string {
  const file = join(root, 'pom.xml');
  const pom = readFileSync(file, 'utf8');
  const close = pom.indexOf('</modules>');
  if (close < 0) throw new CliError('No <modules> in the root pom.xml.');
  const indent = /\n([ \t]*)<module>/.exec(pom)?.[1] ?? '        ';
  const line = `${indent}<module>projects/${name}/backend</module>\n`;
  const lineStart = pom.lastIndexOf('\n', close) + 1;
  writeFileSync(file, pom.slice(0, lineStart) + line + pom.slice(lineStart));
  return 'pom.xml';
}

function envExample(p: NewProject): string {
  return `# Copy to .env (gitignored). See docs/configuration.md.
# ${p.name} is project number ${p.number} -> port block ${port(p, 0)}-${port(p, 99)}.

UB_PROJECT_NAME=${p.name}

# The frontend's port (yours: the project has none): its URL goes in UB_APP_URL and UB_CORS_ORIGINS.
UB_FRONTEND_PORT=${port(p, 0)}
UB_BACKEND_PORT=${port(p, 1)}
UB_DB_PORT=${port(p, 2)}

UB_DB_NAME=${p.id}
# Owner account: used only by the migrate step (Flyway), never by the backend.
UB_DB_MIGRATION_USER=${p.id}_owner
UB_DB_MIGRATION_PASSWORD=${p.id}_owner_local
# Application account: used by the backend; created by db/callbacks/beforeMigrate.sql.
UB_DB_APP_USER=${p.id}_app
UB_DB_APP_PASSWORD=${p.id}_app_local

# Which deployment: local, staging or production (selects db/seeds/<env>).
UB_ENV=local
# The session cookie is HTTPS-only by default outside dev mode (Docker images). Locally everything is plain HTTP.
UB_AUTH_COOKIE_SECURE=false
# The frontend's URL, for the links in the verification and password reset emails (docs/authentication.md).
UB_APP_URL=http://localhost:${port(p, 0)}
# true: no session before the email address is confirmed (signup gives none, login answers 403).
UB_AUTH_REQUIRE_VERIFIED_EMAIL=false
# Origins allowed to call the backend with the session cookie, comma-separated (docs/deployment.md): your frontend.
UB_CORS_ORIGINS=http://localhost:${port(p, 0)}

# Storage: local (disk) or s3 (RustFS in Docker Compose).
UB_STORAGE_TYPE=local
# Upload limits (docs/storage.md): the largest file in MB (1 to 1024), and the content types accepted, comma-separated,
# e.g. image/*,application/pdf. Empty: any.
UB_STORAGE_MAX_FILE_SIZE_MB=10
UB_STORAGE_ALLOWED_TYPES=
UB_S3_PORT=${port(p, 3)}
UB_S3_CONSOLE_PORT=${port(p, 4)}
UB_S3_BUCKET=${p.name}
UB_S3_ACCESS_KEY=${p.id}_s3_local
UB_S3_SECRET_KEY=${p.id}_s3_local_secret

# Email (docs/email.md): Mailpit catches every email; read them at http://localhost:${port(p, 5)}.
UB_MAIL_PORT=${port(p, 5)}
UB_SMTP_PORT=${port(p, 6)}
UB_EMAIL_FROM=${pascal(p.name)} <no-reply@${p.name}.localhost>
`;
}

function compose(p: NewProject): string {
  const backendDir = p.backend === 'node' ? 'backend-node' : 'backend';
  // In the repository the image is built from its root (it has the framework); a standalone project is its own root.
  const build =
    p.layout === 'repository'
      ? `context: ../..\n      dockerfile: projects/${p.name}/${backendDir}/Dockerfile`
      : `context: .\n      dockerfile: ${backendDir}/Dockerfile`;
  return `# Dev mode:         unobase up      (PostgreSQL + migrate + RustFS + Mailpit; run the backend with unobase dev)
# Full Docker mode: unobase up --full   (the backend too, from its image)
# See docs/cli.md, docs/development-and-testing.md and docs/configuration.md.

name: ${p.name}

services:
  postgres:
    image: postgres:19
    environment:
      POSTGRES_DB: \${UB_DB_NAME:-${p.id}}
      POSTGRES_USER: \${UB_DB_MIGRATION_USER:-${p.id}_owner}
      POSTGRES_PASSWORD: \${UB_DB_MIGRATION_PASSWORD:-${p.id}_owner_local}
    ports:
      - "\${UB_DB_PORT:-${port(p, 2)}}:5432"
    volumes:
      - postgres-data:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $\${POSTGRES_USER} -d $\${POSTGRES_DB}"]
      interval: 2s
      timeout: 3s
      retries: 30

  # Applies db/ with Flyway, then exits. The app never migrates (docs/migrations.md). Again after changing SQL:
  # unobase migrate
  migrate:
    image: flyway/flyway:13.13.0-alpine
    command: migrate
    environment:
      FLYWAY_URL: jdbc:postgresql://postgres:5432/\${UB_DB_NAME:-${p.id}}
      FLYWAY_USER: \${UB_DB_MIGRATION_USER:-${p.id}_owner}
      FLYWAY_PASSWORD: \${UB_DB_MIGRATION_PASSWORD:-${p.id}_owner_local}
      FLYWAY_LOCATIONS: filesystem:/db/callbacks,filesystem:/db/migrations,filesystem:/db/functions,filesystem:/db/policies,filesystem:/db/seeds/shared,filesystem:/db/seeds/\${UB_ENV:-local}
      FLYWAY_DEFAULT_SCHEMA: private
      FLYWAY_SCHEMAS: private
      FLYWAY_CREATE_SCHEMAS: "true"
      FLYWAY_PLACEHOLDERS_APP_USER: \${UB_DB_APP_USER:-${p.id}_app}
      FLYWAY_PLACEHOLDERS_APP_PASSWORD: \${UB_DB_APP_PASSWORD:-${p.id}_app_local}
      REDGATE_DISABLE_TELEMETRY: "true"
    volumes:
      - ./db:/db:ro
    depends_on:
      postgres:
        condition: service_healthy

  # S3-compatible storage (RustFS), used when UB_STORAGE_TYPE=s3. Console: http://localhost:\${UB_S3_CONSOLE_PORT}
  rustfs:
    image: rustfs/rustfs:1.0.7
    environment:
      RUSTFS_ACCESS_KEY: \${UB_S3_ACCESS_KEY:-${p.id}_s3_local}
      RUSTFS_SECRET_KEY: \${UB_S3_SECRET_KEY:-${p.id}_s3_local_secret}
      RUSTFS_CONSOLE_ENABLE: "true"
    ports:
      - "\${UB_S3_PORT:-${port(p, 3)}}:9000"
      - "\${UB_S3_CONSOLE_PORT:-${port(p, 4)}}:9001"
    volumes:
      - s3-data:/data
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://127.0.0.1:9000/health"]
      interval: 2s
      timeout: 3s
      retries: 30

  # Catches the emails the backend sends (docs/email.md): nothing leaves the machine. Read them at
  # http://localhost:\${UB_MAIL_PORT}; the backend sends to SMTP port \${UB_SMTP_PORT} (inside Docker: mailpit:1025).
  mailpit:
    image: axllent/mailpit:v1.34.1
    ports:
      - "\${UB_MAIL_PORT:-${port(p, 5)}}:8025"
      - "\${UB_SMTP_PORT:-${port(p, 6)}}:1025"
    healthcheck:
      test: ["CMD", "/mailpit", "readyz"]
      interval: 2s
      timeout: 3s
      retries: 30

  backend:
    profiles: [full]
    build:
      ${build}
    environment:
      UB_DB_HOST: postgres
      UB_DB_PORT: "5432"
      UB_DB_NAME: \${UB_DB_NAME:-${p.id}}
      UB_DB_APP_USER: \${UB_DB_APP_USER:-${p.id}_app}
      UB_DB_APP_PASSWORD: \${UB_DB_APP_PASSWORD:-${p.id}_app_local}
      UB_ENV: \${UB_ENV:-local}
      UB_DEV_MODE: \${UB_DEV_MODE:-false}
      UB_CORS_ORIGINS: \${UB_CORS_ORIGINS:-}
      UB_AUTH_COOKIE_SECURE: \${UB_AUTH_COOKIE_SECURE:-false}
      UB_APP_URL: \${UB_APP_URL:-http://localhost:${port(p, 0)}}
      UB_AUTH_REQUIRE_VERIFIED_EMAIL: \${UB_AUTH_REQUIRE_VERIFIED_EMAIL:-false}
      UB_STORAGE_TYPE: \${UB_STORAGE_TYPE:-local}
      UB_STORAGE_MAX_FILE_SIZE_MB: \${UB_STORAGE_MAX_FILE_SIZE_MB:-10}
      UB_STORAGE_ALLOWED_TYPES: \${UB_STORAGE_ALLOWED_TYPES:-}
      UB_S3_ENDPOINT: http://rustfs:9000
      UB_S3_REGION: us-east-1
      UB_S3_BUCKET: \${UB_S3_BUCKET:-${p.name}}
      UB_S3_ACCESS_KEY: \${UB_S3_ACCESS_KEY:-${p.id}_s3_local}
      UB_S3_SECRET_KEY: \${UB_S3_SECRET_KEY:-${p.id}_s3_local_secret}
      UB_S3_CREATE_BUCKET: "true"
      UB_SMTP_HOST: mailpit
      UB_SMTP_PORT: "1025"
      UB_SMTP_SECURITY: none
      UB_EMAIL_FROM: \${UB_EMAIL_FROM:-${pascal(p.name)} <no-reply@${p.name}.localhost>}
    ports:
      - "\${UB_BACKEND_PORT:-${port(p, 1)}}:8080"
    volumes:
      - storage-data:/app/data/storage
    depends_on:
      migrate:
        condition: service_completed_successfully
      rustfs:
        condition: service_healthy
      mailpit:
        condition: service_healthy

volumes:
  postgres-data:
  s3-data:
  storage-data:
`;
}

function nxProject(p: NewProject): string {
  const target = (command: string, continuous = false) => ({
    executor: 'nx:run-commands',
    ...(continuous ? { continuous: true } : {}),
    options: { command: `npx unobase ${command}`, cwd: `projects/${p.name}` },
  });
  return (
    JSON.stringify(
      {
        name: p.name,
        $schema: '../../node_modules/nx/schemas/project-schema.json',
        projectType: 'application',
        tags: [`project:${p.name}`],
        targets: {
          up: target('up'),
          'up-full': target('up --full'),
          migrate: target('migrate'),
          dev: target('dev', true),
          down: target('down'),
          'db-reset': target('db-reset'),
        },
      },
      null,
      2,
    ) + '\n'
  );
}

function readme(p: NewProject): string {
  const backend = p.backend === 'node' ? '`backend-node/` (Node)' : '`backend/` (Java, Spring Boot)';
  return `# ${p.name}

A [Unobase](https://github.com/klagrida/unobase) project: the backend ${backend}, and the database in \`db/\`. Created
by \`unobase create\` (${DOCS}/cli.md). Needs Node 26 and Docker.

## Run it

\`\`\`bash
${p.layout === 'standalone' ? 'npm install\n' : ''}npx unobase dev        # PostgreSQL, storage and Mailpit in Docker, the migrations, then the backend
\`\`\`

- API: http://localhost:${port(p, 1)} (documentation: http://localhost:${port(p, 1)}/docs)
- Emails: http://localhost:${port(p, 5)} (Mailpit)
- Your frontend: http://localhost:${port(p, 0)} is expected (\`UB_APP_URL\`, \`UB_CORS_ORIGINS\` in \`.env\`); call the API with the TypeScript client, \`@unobase/client\` (${DOCS}/client.md).
- Everything in Docker, the backend from its image: \`npx unobase up --full\`.

## Add to it

- A table: \`npx unobase new migration create_invoices\`, then \`npx unobase migrate\`.
- An API function: \`npx unobase new function list_invoices\` (exposed at \`POST /rpc/list_invoices\`).
- Row-level security: \`npx unobase new policy invoices\`.
- Your own endpoints: describe them in \`api/openapi.yaml\`, write them in the backend.

The SQL in \`db/\` (auth, storage, realtime, jobs, email) is yours: change it with new migrations.
`;
}

const API_SPEC = `# The project's own endpoints (docs/openapi.md, "Custom endpoints"): describe them here, API first, then write them in
# the backend. The SQL functions in the public schema are documented automatically.
paths: {}
`;

const REALTIME_AUTHORIZE = `-- Who may subscribe to which realtime channel (docs/realtime.md, "Channels"). Run by the backend as the user, so RLS
-- applies. The \`user\` channel (the user's own events) is handled by the backend and always allowed; anything this
-- function doesn't accept is refused. Add your channels, e.g.
--   WHEN channel ~ '^room:[a-z0-9-]+$' THEN ub_auth.user_id() IS NOT NULL
CREATE OR REPLACE FUNCTION ub_realtime.authorize(channel text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT CASE
        WHEN false THEN true
        ELSE false
    END
$$;
`;

/** A standalone project's package.json: its backend is an npm workspace, and the unobase command a dev tool. */
function rootPackage(p: NewProject): string {
  return (
    JSON.stringify(
      {
        name: p.name,
        version: '0.0.0',
        private: true,
        type: 'module',
        engines: { node: '>=26' },
        workspaces: ['backend-node'],
        scripts: { dev: 'unobase dev', typecheck: 'tsc -p backend-node' },
        devDependencies: { '@unobase/cli': `^${VERSION}`, '@types/node': '^26.0.0', typescript: '~6.0.3' },
      },
      null,
      2,
    ) + '\n'
  );
}

function nodeBackend(p: NewProject): Record<string, string> {
  const files = p.layout === 'repository' ? nodeRepositoryFiles(p) : nodeStandaloneFiles(p);
  return {
    'backend-node/package.json':
      JSON.stringify(
        {
          name: `${p.name}-backend-node`,
          version: '0.0.0',
          private: true,
          description: `The ${p.name} backend on Node: the Unobase server plus the project's own routes.`,
          type: 'module',
          engines: { node: '>=26' },
          // In the repository, the framework's own (an npm workspace); else from npm.
          dependencies: { '@unobase/server': p.layout === 'repository' ? '*' : `^${VERSION}` },
        },
        null,
        2,
      ) + '\n',
    'backend-node/tsconfig.json': `{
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
`,
    'backend-node/src/main.ts': `/**
 * The ${p.name} backend on Node: the Unobase server (auth, RPC, storage, realtime, jobs, email) plus the project's own
 * routes (docs/backend-node.md). Run: npx unobase dev
 */
import { resolve } from 'node:path';

import { start } from '@unobase/server';

await start({
  // Local defaults (.env has the same values). Environment variables win.
  defaults: {
    UB_BACKEND_PORT: '${port(p, 1)}',
    UB_DB_HOST: 'localhost',
    UB_DB_PORT: '${port(p, 2)}',
    UB_DB_NAME: '${p.id}',
    UB_DB_APP_USER: '${p.id}_app',
    UB_DB_APP_PASSWORD: '${p.id}_app_local',
    UB_ENV: 'local',
    UB_DB_LOCATION: resolve(import.meta.dirname, '../../db'),
    UB_API_LOCATION: resolve(import.meta.dirname, '../../api'),
    // Your frontend, for the links in emails (docs/authentication.md).
    UB_APP_URL: 'http://localhost:${port(p, 0)}',
    // Mailpit from Docker Compose (docs/email.md).
    UB_SMTP_HOST: 'localhost',
    UB_SMTP_PORT: '${port(p, 6)}',
    UB_SMTP_SECURITY: 'none',
    UB_EMAIL_FROM: '${pascal(p.name)} <no-reply@${p.name}.localhost>',
  },

  // The project's own routes, described in ../../api/openapi.yaml (docs/openapi.md, "Custom endpoints"), e.g.
  //   app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
  configure: () => {},
});
`,
    ...files,
  };
}

/** Standalone: an image built from the project folder, with @unobase/server from npm. */
function nodeStandaloneFiles(p: NewProject): Record<string, string> {
  return {
    'backend-node/Dockerfile': `# Build context: the project folder (see compose.yaml). Node runs the backend's TypeScript files directly (type
# stripping) and @unobase/server's JavaScript: no build step, only production dependencies.

FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend-node/package.json backend-node/package.json
RUN npm ci --omit=dev --workspace ${p.name}-backend-node --no-audit --no-fund

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules node_modules
COPY backend-node/package.json backend-node/package.json
COPY backend-node/src backend-node/src
COPY db db
COPY api api
RUN addgroup -S -g 10001 app && adduser -S -D -H -u 10001 -G app app \\
    && mkdir -p /app/data/storage && chown -R app:app /app/data
ENV UB_DEV_MODE=false \\
    UB_BACKEND_PORT=8080 \\
    UB_DB_LOCATION=/app/db \\
    UB_API_LOCATION=/app/api \\
    UB_STORAGE_LOCAL_PATH=/app/data/storage
USER app
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=3s --start-period=10s --retries=40 \\
    CMD wget -qO- http://127.0.0.1:8080/actuator/health >/dev/null || exit 1
CMD ["node", "backend-node/src/main.ts"]
`,
    '.dockerignore': '**/node_modules\n.env\n',
  };
}

/** In the repository: an Nx project, and an image built from the repository root with the framework's sources. */
function nodeRepositoryFiles(p: NewProject): Record<string, string> {
  const dir = `projects/${p.name}/backend-node`;
  return {
    'backend-node/project.json':
      JSON.stringify(
        {
          name: `${p.name}-backend-node`,
          $schema: '../../../node_modules/nx/schemas/project-schema.json',
          projectType: 'application',
          sourceRoot: `${dir}/src`,
          tags: [`project:${p.name}`, 'type:backend'],
          implicitDependencies: ['backend-node'],
          targets: {
            serve: {
              executor: 'nx:run-commands',
              continuous: true,
              options: { command: 'node --watch src/main.ts', cwd: dir, env: { UB_DEV_MODE: 'true' } },
            },
            typecheck: {
              executor: 'nx:run-commands',
              cache: true,
              inputs: ['default', '^default'],
              options: { command: 'tsc -p tsconfig.json', cwd: dir },
            },
          },
        },
        null,
        2,
      ) + '\n',
    'backend-node/Dockerfile': `# Build context: repository root (see projects/${p.name}/compose.yaml).
# Node runs the TypeScript files directly (type stripping): no build step, only production dependencies.

FROM node:26-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json .npmrc ./
COPY framework/backend-node/package.json framework/backend-node/package.json
COPY ${dir}/package.json ${dir}/package.json
RUN npm ci --omit=dev --workspace ${p.name}-backend-node --no-audit --no-fund

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
# Same layout as the workspace: node_modules/@unobase/server links to framework/backend-node.
COPY --from=deps /workspace/node_modules node_modules
COPY framework/backend-node/package.json framework/backend-node/package.json
COPY framework/backend-node/src framework/backend-node/src
COPY framework/spec framework/spec
COPY ${dir}/package.json ${dir}/package.json
COPY ${dir}/src ${dir}/src
COPY projects/${p.name}/db db
COPY projects/${p.name}/api api
RUN addgroup -S -g 10001 app && adduser -S -D -H -u 10001 -G app app \\
    && mkdir -p /app/data/storage && chown -R app:app /app/data
ENV UB_DEV_MODE=false \\
    UB_BACKEND_PORT=8080 \\
    UB_DB_LOCATION=/app/db \\
    UB_API_LOCATION=/app/api \\
    UB_STORAGE_LOCAL_PATH=/app/data/storage
USER app
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=3s --start-period=10s --retries=40 \\
    CMD wget -qO- http://127.0.0.1:8080/actuator/health >/dev/null || exit 1
CMD ["node", "${dir}/src/main.ts"]
`,
  };
}

function javaBackend(p: NewProject): Record<string, string> {
  const dir = `projects/${p.name}/backend`;
  const app = `${pascal(p.name)}Application`;
  const source = `backend/src/main/java/${p.javaPackage.replaceAll('.', '/')}`;
  return {
    'backend/pom.xml': `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>

    <parent>
        <groupId>dev.unobase</groupId>
        <artifactId>unobase-root</artifactId>
        <version>0.1.0-SNAPSHOT</version>
        <relativePath>../../../pom.xml</relativePath>
    </parent>

    <artifactId>${p.name}-backend</artifactId>
    <name>${p.name} backend</name>

    <dependencies>
        <dependency>
            <groupId>dev.unobase</groupId>
            <artifactId>unobase-spring-boot-starter</artifactId>
        </dependency>
        <dependency>
            <groupId>org.springframework.boot</groupId>
            <artifactId>spring-boot-starter-actuator</artifactId>
        </dependency>
        <dependency>
            <groupId>org.springframework.boot</groupId>
            <artifactId>spring-boot-starter-test</artifactId>
            <scope>test</scope>
        </dependency>
    </dependencies>

    <build>
        <finalName>${p.name}-backend</finalName>
        <plugins>
            <plugin>
                <groupId>org.springframework.boot</groupId>
                <artifactId>spring-boot-maven-plugin</artifactId>
            </plugin>
        </plugins>
    </build>
</project>
`,
    [`${source}/${app}.java`]: `package ${p.javaPackage};

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

/**
 * The ${p.name} backend: the Unobase starter (auth, RPC, storage, realtime, jobs, email) plus the project's own
 * endpoints, next to this class (docs/backend.md). Run: npx unobase dev
 */
@SpringBootApplication
public class ${app} {

    public static void main(String[] args) {
        SpringApplication.run(${app}.class, args);
    }
}
`,
    'backend/src/main/resources/application.yml': `# Values come from environment variables (see ../../.env.example); the defaults work for local development.
spring:
  application:
    name: ${p.name}
  # The app never migrates and never gets the owner account: Flyway runs before it starts (docs/migrations.md).
  datasource:
    url: jdbc:postgresql://\${UB_DB_HOST:localhost}:\${UB_DB_PORT:${port(p, 2)}}/\${UB_DB_NAME:${p.id}}
    username: \${UB_DB_APP_USER:${p.id}_app}
    password: \${UB_DB_APP_PASSWORD:${p.id}_app_local}

server:
  port: \${UB_BACKEND_PORT:${port(p, 1)}}

unobase:
  environment: \${UB_ENV:local}
  # Your frontend's URL, for the links in emails (docs/authentication.md).
  app-url: \${UB_APP_URL:http://localhost:${port(p, 0)}}
  dev-mode: \${UB_DEV_MODE:false}
  db:
    location: \${UB_DB_LOCATION:../db}
  api:
    location: \${UB_API_LOCATION:../api}
  cors:
    origins: \${UB_CORS_ORIGINS:}
  auth:
    cookie-secure: \${UB_AUTH_COOKIE_SECURE:}
    require-verified-email: \${UB_AUTH_REQUIRE_VERIFIED_EMAIL:false}
  email:
    from: \${UB_EMAIL_FROM:${pascal(p.name)} <no-reply@${p.name}.localhost>}
    smtp:
      # Locally: Mailpit from Docker Compose. Empty host: no server, emails are written to the log.
      host: \${UB_SMTP_HOST:localhost}
      port: \${UB_SMTP_PORT:${port(p, 6)}}
      username: \${UB_SMTP_USERNAME:}
      password: \${UB_SMTP_PASSWORD:}
      security: \${UB_SMTP_SECURITY:none}
  storage:
    type: \${UB_STORAGE_TYPE:local}
    max-file-size-mb: \${UB_STORAGE_MAX_FILE_SIZE_MB:10}
    allowed-types: \${UB_STORAGE_ALLOWED_TYPES:}
    local:
      path: \${UB_STORAGE_LOCAL_PATH:data/storage}
    s3:
      endpoint: \${UB_S3_ENDPOINT:}
      region: \${UB_S3_REGION:auto}
      bucket: \${UB_S3_BUCKET:}
      public-bucket: \${UB_S3_PUBLIC_BUCKET:}
      access-key: \${UB_S3_ACCESS_KEY:}
      secret-key: \${UB_S3_SECRET_KEY:}
      create-bucket: \${UB_S3_CREATE_BUCKET:false}

management:
  endpoints:
    web:
      exposure:
        include: health
`,
    'backend/project.json':
      JSON.stringify(
        {
          name: `${p.name}-backend`,
          $schema: '../../../node_modules/nx/schemas/project-schema.json',
          projectType: 'application',
          sourceRoot: `${dir}/src/main/java`,
          tags: [`project:${p.name}`, 'type:backend'],
          implicitDependencies: ['backend-java'],
          targets: {
            build: {
              executor: 'nx:run-commands',
              options: {
                command: `node tools/mvnw.mjs -B -pl ${dir} -am package -DskipTests`,
                cwd: '{workspaceRoot}',
              },
            },
          },
        },
        null,
        2,
      ) + '\n',
    'backend/Dockerfile': `# Build context: repository root (see projects/${p.name}/compose.yaml).
FROM maven:3.9.16-eclipse-temurin-25 AS build
WORKDIR /workspace
COPY pom.xml ./
COPY framework/backend-java framework/backend-java
COPY framework/spec framework/spec
COPY ${dir} ${dir}
# Not through the root pom's modules: they list every project, and only this one is copied.
RUN --mount=type=cache,target=/root/.m2 mvn -B -q -N install \\
    && mvn -B -q -f framework/backend-java/pom.xml install -DskipTests \\
    && mvn -B -q -f ${dir}/pom.xml package -DskipTests

FROM eclipse-temurin:25-jre
RUN apt-get update \\
    && apt-get install -y --no-install-recommends curl \\
    && apt-get clean \\
    && useradd --system --uid 10001 --create-home app
WORKDIR /app
COPY --from=build /workspace/${dir}/target/${p.name}-backend.jar app.jar
COPY projects/${p.name}/db db
COPY projects/${p.name}/api api
RUN mkdir -p /app/data/storage && chown -R app /app/data
ENV UB_DEV_MODE=false \\
    SERVER_PORT=8080 \\
    UB_DB_LOCATION=/app/db \\
    UB_API_LOCATION=/app/api \\
    UB_STORAGE_LOCAL_PATH=/app/data/storage
USER app
EXPOSE 8080
HEALTHCHECK --interval=3s --timeout=3s --start-period=20s --retries=40 \\
    CMD curl -fsS http://localhost:8080/actuator/health || exit 1
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
`,
  };
}
