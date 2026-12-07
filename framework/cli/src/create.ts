/**
 * `unobase create <name>` (docs/cli.md): a new project, backend only. The frontend is the developer's, with the
 * TypeScript client. Two layouts:
 * - in the Unobase repository: projects/<name>, with the next free port block, built with the repository's framework;
 * - anywhere else (standalone): <name>/, its own repository, using @unobase/server from npm.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { CliError, parseEnv } from './project.ts';

export type Layout = 'repository' | 'standalone';

/** This package's folder: src/ in this repository, dist/ in the npm package, both one level down. */
const PACKAGE_DIR = new URL('..', import.meta.url);

/** The version of @unobase/cli, and of @unobase/server (released together): a standalone project depends on it. */
export const VERSION = (JSON.parse(readFileSync(new URL('package.json', PACKAGE_DIR), 'utf8')) as { version: string })
  .version;

const DOCS = 'https://github.com/klagrida/unobase/blob/main/docs';

/** Everything about the new project that its files depend on. */
export interface NewProject {
  /** Folder and Compose name, e.g. `my-shop`. */
  name: string;
  /** For PostgreSQL names (database, accounts, bucket): `my_shop`. */
  id: string;
  /** Its number: ports 10000 + 100 × number + 0…99. */
  number: number;
  layout: Layout;
}

const NAME = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;

export function newProject(name: string, number: number, layout: Layout = 'repository'): NewProject {
  if (!NAME.test(name) || name.includes('--')) {
    throw new CliError(
      `The project name must be 2 to 32 lowercase letters, digits and single dashes, starting with a letter: ${name}`,
    );
  }
  return { name, id: name.replaceAll('-', '_'), number, layout };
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
    'unobase.json': '{}\n',
    ...(p.layout === 'repository'
      ? { 'project.json': nxProject(p) }
      : { 'package.json': rootPackage(p), '.gitignore': 'node_modules/\ndist/\n.env\n' }),
    'README.md': readme(p),
    'api/openapi.yaml': API_SPEC,
    'db/migrations/.gitkeep': '',
    'db/functions/R__1_010_realtime_authorize.sql': REALTIME_AUTHORIZE,
    'db/policies/.gitkeep': '',
    'db/seeds/shared/.gitkeep': '',
    'db/seeds/local/.gitkeep': '',
    'db/seeds/staging/.gitkeep': '',
    'db/seeds/production/.gitkeep': '',
  };
  return { ...files, ...nodeBackend(p) };
}

export interface CreateResult {
  dir: string;
  project: NewProject;
  /** Repository files changed so the new backend builds: the npm workspaces. */
  changed: string[];
}

/** Creates projects/<name> in the repository at `root`. */
export function createProject(root: string, name: string): CreateResult {
  const projectsDir = join(root, 'projects');
  const dir = join(projectsDir, name);
  if (existsSync(dir)) throw new CliError(`projects/${name} already exists.`);
  const project = newProject(name, nextProjectNumber(projectsDir));
  writeProject(dir, project);
  return { dir, project, changed: [addWorkspace(root, name)] };
}

/**
 * Creates <name>/ in `parent`: a project in its own repository, using @unobase/server from npm. Port block 1
 * (10100-10199), as nothing tells which blocks the developer's other projects use; .env changes them.
 */
export function createStandalone(parent: string, name: string): CreateResult {
  const dir = join(parent, name);
  if (existsSync(dir)) throw new CliError(`${name} already exists.`);
  const project = newProject(name, 1, 'standalone');
  writeProject(dir, project);
  return { dir, project, changed: [] };
}

/** Writes the project's files. Its db/ starts with its own SQL only: the framework's is applied first, from the
 * framework's package (docs/migrations.md). */
function writeProject(dir: string, project: NewProject): void {
  const files = projectFiles(project);
  // The local .env, like .env.example (gitignored: secrets go there).
  files['.env'] = files['.env.example']!;
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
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
# Application account: used by the backend; created by the framework's migrate step.
UB_DB_APP_USER=${p.id}_app
UB_DB_APP_PASSWORD=${p.id}_app_local

# Which deployment: local, staging, production or your own (selects db/seeds/<env>, which must exist).
UB_ENV=local
# The session cookie is HTTPS-only by default outside dev mode (Docker images). Locally everything is plain HTTP.
UB_AUTH_COOKIE_SECURE=false
# The frontend's URL, for the links in the verification and password reset emails (docs/authentication.md).
UB_APP_URL=http://localhost:${port(p, 0)}
# true: no session before the email address is confirmed (signup gives none, login answers 403).
UB_AUTH_REQUIRE_VERIFIED_EMAIL=false
# Signs the session cookie (docs/better-auth.md): at least 32 characters. This one is for local use only: set your
# own in staging and production (openssl rand -base64 32). Changing it logs everyone out.
UB_AUTH_SECRET=${p.id}_local_auth_secret_not_for_production
# External mode (docs/external-auth.md): a login server (Keycloak, any OpenID Connect provider) has the accounts, shared
# by the company's apps, instead of this app. The backend reads the server's keys at UB_AUTH_ISSUER; the tokens must be
# made for UB_AUTH_AUDIENCE; the frontend logs in with the public client UB_AUTH_CLIENT_ID.
# UB_AUTH_MODE=external
# UB_AUTH_ISSUER=https://login.example.com/realms/company
# UB_AUTH_AUDIENCE=${p.id}-api
# UB_AUTH_CLIENT_ID=${p.id}
# UB_AUTH_ROLES_CLAIM=realm_access.roles
# With a Unobase app as the login server (docs/login-server.md): its issuer is its URL + /auth, the audience is this
# app's API URL, UB_AUTH_ROLES_CLAIM=roles, and the frontend asks for refresh tokens:
# UB_AUTH_SCOPE=openid email profile offline_access
# Or this app is the company's login server itself: it signs tokens for the apps registered with
# ub_auth.register_client (not with external mode):
# UB_AUTH_LOGIN_SERVER=true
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
  const backendDir = 'backend-node';
  // In the repository the image is built from its root (it has the framework); a standalone project is its own root.
  const build =
    p.layout === 'repository'
      ? `context: ../..\n      dockerfile: projects/${p.name}/${backendDir}/Dockerfile`
      : `context: .\n      dockerfile: ${backendDir}/Dockerfile`;
  // The framework's SQL: in the repository, framework/sql; else in @unobase/server (installed by npm install).
  const frameworkSql = p.layout === 'repository' ? '../../framework/sql' : './node_modules/@unobase/server/sql';
  return `# Dev mode:         unobase up      (PostgreSQL + migrate + RustFS + Mailpit; run the backend with unobase dev)
# Full Docker mode: unobase up --full   (the backend too, from its image)
# See docs/cli.md, docs/development-and-testing.md and docs/configuration.md.

name: ${p.name}

# Flyway's settings, shared by the two migrate services below. The framework's SQL comes with its package.
x-flyway: &flyway
  image: flyway/flyway:13.13.0-alpine
  command: migrate
  volumes:
    - ${frameworkSql}:/framework:ro
    - ./db:/db:ro
  depends_on:
    postgres:
      condition: service_healthy

x-flyway-env: &flyway-env
  FLYWAY_URL: jdbc:postgresql://postgres:5432/\${UB_DB_NAME:-${p.id}}
  FLYWAY_USER: \${UB_DB_MIGRATION_USER:-${p.id}_owner}
  FLYWAY_PASSWORD: \${UB_DB_MIGRATION_PASSWORD:-${p.id}_owner_local}
  FLYWAY_CREATE_SCHEMAS: "true"
  FLYWAY_PLACEHOLDERS_APP_USER: \${UB_DB_APP_USER:-${p.id}_app}
  FLYWAY_PLACEHOLDERS_APP_PASSWORD: \${UB_DB_APP_PASSWORD:-${p.id}_app_local}
  REDGATE_DISABLE_TELEMETRY: "true"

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

  # The migrate step, in two Flyway runs that exit when done (docs/migrations.md). The app never migrates. Again
  # after changing SQL: unobase migrate
  # 1. The framework's SQL (auth, storage, realtime, jobs, email), with its own history table.
  migrate-framework:
    <<: *flyway
    environment:
      <<: *flyway-env
      FLYWAY_LOCATIONS: filesystem:/framework/callbacks,filesystem:/framework/migrations,filesystem:/framework/functions
      FLYWAY_DEFAULT_SCHEMA: ub_flyway
      FLYWAY_SCHEMAS: ub_flyway
      FLYWAY_TABLE: schema_history

  # 2. The project's db/, after the framework's.
  migrate:
    <<: *flyway
    environment:
      <<: *flyway-env
      FLYWAY_LOCATIONS: filesystem:/framework/callbacks,filesystem:/db/migrations,filesystem:/db/functions,filesystem:/db/policies,filesystem:/db/seeds/shared,filesystem:/db/seeds/\${UB_ENV:-local}
      FLYWAY_DEFAULT_SCHEMA: private
      FLYWAY_SCHEMAS: private
    depends_on:
      migrate-framework:
        condition: service_completed_successfully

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
    # Every setting of .env reaches the backend (docs/configuration.md): one added there works in Docker too.
    # environment: wins: what differs inside Docker (the other services' addresses, the image's port and paths), and
    # defaults for a project without .env.
    env_file:
      - path: .env
        required: false
    environment:
      UB_BACKEND_PORT: "8080"
      UB_DB_LOCATION: /app/db
      UB_API_LOCATION: /app/api
      UB_STORAGE_LOCAL_PATH: /app/data/storage
      # The owner account runs the migrations, never the backend (docs/migrations.md).
      UB_DB_MIGRATION_USER: ""
      UB_DB_MIGRATION_PASSWORD: ""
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
      UB_AUTH_SECRET: \${UB_AUTH_SECRET:-${p.id}_local_auth_secret_not_for_production}
      UB_AUTH_MODE: \${UB_AUTH_MODE:-default}
      UB_AUTH_ISSUER: \${UB_AUTH_ISSUER:-}
      UB_AUTH_AUDIENCE: \${UB_AUTH_AUDIENCE:-}
      UB_AUTH_CLIENT_ID: \${UB_AUTH_CLIENT_ID:-}
      UB_AUTH_ROLES_CLAIM: \${UB_AUTH_ROLES_CLAIM:-}
      UB_AUTH_SCOPE: \${UB_AUTH_SCOPE:-}
      UB_AUTH_LOGIN_SERVER: \${UB_AUTH_LOGIN_SERVER:-false}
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
  return `# ${p.name}

A [Unobase](https://github.com/klagrida/unobase) project: the backend in \`backend-node/\`, and the database in \`db/\`. Created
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

The SQL in \`db/\` is yours. The framework's (auth, storage, realtime, jobs, email) comes with \`@unobase/server\` and is applied first (${DOCS}/migrations.md).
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
CREATE OR REPLACE FUNCTION private.realtime_authorize(channel text)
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
 * routes (docs/backend.md). Run: npx unobase dev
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
    // Signs the session cookie (docs/better-auth.md): local only, like ../.env.example.
    UB_AUTH_SECRET: '${p.id}_local_auth_secret_not_for_production',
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
COPY framework/sql framework/sql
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
