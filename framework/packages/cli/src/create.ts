/**
 * `unobase create <name>` (docs/cli.md): a new project, backend only. The frontend is the developer's, with the
 * TypeScript client. Two layouts:
 * - in the Unobase repository: projects/<name>, with the next free port block, built with the repository's framework;
 * - anywhere else (standalone): <name>/, its own repository, using the @unobase packages from npm.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  type BackendChoice,
  backendFiles,
  dbProjectName,
  infraProjectName,
  DEFAULT_BACKEND,
  FRAMEWORK_NAMES,
  projectVersions,
  withVersions,
} from './backend.ts';
import { addToYaml, at, catalogFile } from './catalog.ts';
import { command, NPM, type PackageManager, unobaseCommand, versionOf } from './package-manager.ts';
import { CliError, parseEnv } from './project.ts';
import { DOCS, type Layout, type NewProject, pascal, port, VERSION } from './template.ts';

export { type Layout, type NewProject, VERSION } from './template.ts';

const NAME = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;

export function newProject(
  name: string,
  number: number,
  layout: Layout = 'repository',
  packageManager: PackageManager = NPM,
): NewProject {
  if (!NAME.test(name) || name.includes('--')) {
    throw new CliError(
      `The project name must be 2 to 32 lowercase letters, digits and single dashes, starting with a letter: ${name}`,
    );
  }
  return { name, id: name.replaceAll('-', '_'), number, layout, packageManager };
}

/**
 * The next free project number: one more than the highest used by projects/* (read from the ports of their
 * infra/.env.example, as the demo's 10102 is number 1).
 */
export function nextProjectNumber(projectsDir: string): number {
  let max = 0;
  if (existsSync(projectsDir)) {
    for (const entry of readdirSync(projectsDir)) {
      const example = join(projectsDir, entry, 'infra', '.env.example');
      if (!existsSync(example)) continue;
      const port = Number(parseEnv(readFileSync(example, 'utf8'))['UB_DB_PORT']);
      if (port >= 10100) max = Math.max(max, Math.floor((port - 10000) / 100));
    }
  }
  if (max >= 554) throw new CliError('No port block left (the last one is 65400-65499).');
  return max + 1;
}

/** The project's files, by path relative to its folder (the starter SQL is copied separately). */
export function projectFiles(p: NewProject, backend: BackendChoice = DEFAULT_BACKEND): Record<string, string> {
  const files: Record<string, string> = {
    // The environment: Docker Compose and the settings every part of the project shares.
    'infra/.env.example': envExample(p),
    'infra/compose.yaml': compose(p, backend.dir),
    // `unobase dev` runs the backend in backend/, or in the folder named here (unobase.json: only when needed).
    ...(backend.dir === DEFAULT_BACKEND.dir
      ? {}
      : { 'unobase.json': JSON.stringify({ backend: backend.dir }, null, 2) + '\n' }),
    ...(p.layout === 'repository'
      ? { 'infra/project.json': nxInfraProject(p), 'db/project.json': nxDbProject(p) }
      : {
          'package.json': rootPackage(p, backend),
          // Yarn's own files: its install state, its cache when local.
          '.gitignore': `node_modules/\ndist/\n.env\n${p.packageManager.name === 'yarn' ? '.yarn/\n' : ''}`,
          // pnpm's workspaces are in their own file, not in package.json; pnpm's and Yarn's catalog has the versions.
          ...(p.packageManager.name === 'pnpm'
            ? {
                'pnpm-workspace.yaml': addToYaml(PNPM_WORKSPACE, { workspace: backend.dir, catalog: catalog(backend) })
                  .text,
              }
            : {}),
          ...(p.packageManager.name === 'yarn'
            ? { '.yarnrc.yml': addToYaml(YARNRC, { catalog: catalog(backend) }).text }
            : {}),
        }),
    'README.md': readme(p, backend),
    'db/migrations/.gitkeep': '',
    'db/functions/R__1_010_realtime_authorize.sql': REALTIME_AUTHORIZE,
    'db/policies/.gitkeep': '',
    'db/seeds/shared/.gitkeep': '',
    'db/seeds/local/.gitkeep': '',
    'db/seeds/staging/.gitkeep': '',
    'db/seeds/production/.gitkeep': '',
  };
  const backendSide = backendFiles(p, backend);
  if (p.layout === 'repository') {
    // The backend `create` makes runs the project in dev mode: `nx run <project>-backend:dev` (unobase dev).
    const path = `${backend.dir}/project.json`;
    const nx = JSON.parse(backendSide[path]!) as { targets: Record<string, unknown> };
    nx.targets = { ...nx.targets, dev: unobaseTarget(p, 'dev', true) };
    backendSide[path] = JSON.stringify(nx, null, 2) + '\n';
  }
  return { ...files, ...backendSide };
}

export interface CreateResult {
  dir: string;
  project: NewProject;
  /** Repository files changed so the new backend builds: the npm workspaces. */
  changed: string[];
}

/** Creates projects/<name> in the repository at `root`, with its backend (as `unobase new backend` makes it). */
export function createProject(root: string, name: string, backend: BackendChoice = DEFAULT_BACKEND): CreateResult {
  const projectsDir = join(root, 'projects');
  const dir = join(projectsDir, name);
  if (existsSync(dir)) throw new CliError(`projects/${name} already exists.`);
  const project = newProject(name, nextProjectNumber(projectsDir));
  writeProject(dir, project, backend);
  return { dir, project, changed: [addWorkspace(root, `projects/${name}/${backend.dir}`)] };
}

/**
 * Creates <name>/ in `parent`: a project in its own repository, using the @unobase packages from npm. Port block 1
 * (10100-10199), as nothing tells which blocks the developer's other projects use; .env changes them.
 */
export function createStandalone(
  parent: string,
  name: string,
  backend: BackendChoice = DEFAULT_BACKEND,
  packageManager: PackageManager = NPM,
): CreateResult {
  const dir = join(parent, name);
  if (existsSync(dir)) throw new CliError(`${name} already exists.`);
  const project = newProject(name, 1, 'standalone', packageManager);
  writeProject(dir, project, backend);
  return { dir, project, changed: [] };
}

/** Writes the project's files. Its db/ starts with its own SQL only: the framework's is applied first, from the
 * framework's package (docs/migrations.md). */
function writeProject(dir: string, project: NewProject, backend: BackendChoice): void {
  const files = projectFiles(project, backend);
  // The local .env, like .env.example (gitignored: secrets go there).
  files['infra/.env'] = files['infra/.env.example']!;
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/**
 * Yarn's settings: node_modules, not Plug'n'Play (the backend runs with plain `node` and `tsc`, and Docker Compose
 * mounts the framework's SQL from node_modules/@unobase/core). The @unobase packages are exempt from Yarn's minimum
 * age (npmMinimalAgeGate, a day by default): a release installs the day it is out, the other libraries still wait.
 */
const YARNRC = `# Yarn (unobase create). node_modules, as Node and Docker Compose read them.
nodeLinker: node-modules

# Versions younger than a day are held back (npmMinimalAgeGate), except Unobase's: a release installs the day it is out.
npmPreapprovedPackages:
  - '@unobase/*'
`;

/**
 * pnpm's settings (pnpm-workspace.yaml): its workspaces, the backends (pnpm links the @unobase packages for them), and
 * its catalog, the versions (src/catalog.ts). unobase new backend adds to both.
 */
const PNPM_WORKSPACE = `# pnpm (unobase create): the workspaces, the project's backends; the catalog, one version of each library.
`;

/** Adds the backend to the root package.json's npm workspaces: npm links the @unobase packages for it. */
function addWorkspace(root: string, workspace: string): string {
  const file = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8')) as { workspaces?: string[] };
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

# Email (docs/email.md): Mailpit catches every email; read them at http://localhost:${port(p, 5)}. The backend on this
# machine sends to it here (in Docker: mailpit:1025, compose.yaml).
UB_MAIL_PORT=${port(p, 5)}
UB_SMTP_HOST=localhost
UB_SMTP_PORT=${port(p, 6)}
UB_SMTP_SECURITY=none
UB_EMAIL_FROM=${pascal(p.name)} <no-reply@${p.name}.localhost>
`;
}

function compose(p: NewProject, backendDir: string): string {
  // Its paths are relative to infra/. In the repository the image is built from its root (it has the framework); a
  // standalone project is its own root.
  const build =
    p.layout === 'repository'
      ? `context: ../../..\n      dockerfile: projects/${p.name}/${backendDir}/Dockerfile`
      : `context: ..\n      dockerfile: ${backendDir}/Dockerfile`;
  // The framework's SQL: in the repository, framework/packages/core/sql; else in @unobase/core (installed by npm install).
  const frameworkSql =
    p.layout === 'repository' ? '../../../framework/packages/core/sql' : '../node_modules/@unobase/core/sql';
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
    - ../db:/db:ro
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

/** A `unobase` command as an Nx target, run in the project's folder. */
function unobaseTarget(p: NewProject, command: string, continuous = false) {
  return {
    executor: 'nx:run-commands',
    ...(continuous ? { continuous: true } : {}),
    options: { command: `npx unobase ${command}`, cwd: `projects/${p.name}` },
  };
}

const nxJson = (project: object) => JSON.stringify(project, null, 2) + '\n';

/**
 * The project's environment as an Nx project (`<project>-infra`, in this repository): compose.yaml and .env, and the
 * targets that start and stop it. Its backends depend on it (they run with its .env); it depends on nothing. The
 * project's folder is no Nx project: its parts are (infra, db, the backends).
 */
function nxInfraProject(p: NewProject): string {
  return nxJson({
    name: infraProjectName(p),
    $schema: '../../../node_modules/nx/schemas/project-schema.json',
    projectType: 'application',
    tags: [`project:${p.name}`, 'type:infra'],
    targets: {
      up: unobaseTarget(p, 'up'),
      'up-full': unobaseTarget(p, 'up --full'),
      down: unobaseTarget(p, 'down'),
    },
  });
}

/**
 * The project's database as an Nx project (`<project>-db`, in this repository): its SQL, which its backends depend on
 * (a change to it affects them), and the targets that apply it.
 */
function nxDbProject(p: NewProject): string {
  return nxJson({
    name: dbProjectName(p),
    $schema: '../../../node_modules/nx/schemas/project-schema.json',
    projectType: 'library',
    tags: [`project:${p.name}`, 'type:db'],
    targets: {
      migrate: unobaseTarget(p, 'migrate'),
      'db-reset': unobaseTarget(p, 'db-reset'),
    },
  });
}

function readme(p: NewProject, backend: BackendChoice): string {
  // The project's package manager runs unobase: npx unobase, pnpm exec unobase.
  const ub = unobaseCommand(p.packageManager);
  const install = p.layout === 'standalone' ? `${command(p.packageManager, 'install')}\n` : '';
  return `# ${p.name}

A [Unobase](https://github.com/klagrida/unobase) project: the backend in \`${backend.dir}/\` (${FRAMEWORK_NAMES[backend.framework]}, with the pieces ${backend.pieces.join(', ') || 'none'}), and the database in \`db/\`. Created
by \`unobase create\` (${DOCS}/cli.md). Needs Node 26 and Docker.

## Run it

\`\`\`bash
${install}${ub} dev        # PostgreSQL, storage and Mailpit in Docker, the migrations, then the backend
\`\`\`

- API: http://localhost:${port(p, 1)} (documentation: http://localhost:${port(p, 1)}/docs)
- Emails: http://localhost:${port(p, 5)} (Mailpit)
- Your frontend: http://localhost:${port(p, 0)} is expected (\`UB_APP_URL\`, \`UB_CORS_ORIGINS\` in \`infra/.env\`); call the API with the TypeScript client, \`@unobase/client\` (${DOCS}/client.md).
- Everything in Docker, the backend from its image: \`${ub} up --full\`.

## Add to it

- A table: \`${ub} new migration create_invoices\`, then \`${ub} migrate\`.
- An API function: \`${ub} new function list_invoices\` (exposed at \`POST /rpc/list_invoices\`).
- Row-level security: \`${ub} new policy invoices\`.
- Your own endpoints: describe them in the backend's \`openapi.yaml\`, write them in its \`src/\`.

The backend is yours too: generated once, the framework updates its packages (\`@unobase/core\`, \`@unobase/<piece>\`), never its files. The SQL in \`db/\` is yours. The framework's (auth, storage, realtime, jobs, email) comes with \`@unobase/core\` and is applied first (${DOCS}/migrations.md).
`;
}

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

/**
 * A standalone project's package.json: its backend is a workspace, and the unobase command a dev tool. It has the
 * versions of everything the backend uses, which lists them at `*` (docs/backend.md, "Versions"). npm's and Yarn's
 * workspaces are here, pnpm's in pnpm-workspace.yaml; with pnpm and Yarn, `packageManager` says which (its version is
 * the image's).
 */
/** What a standalone project's root has: the backend's @unobase packages and libraries, and its dev tools. */
function rootVersions(backend: BackendChoice) {
  const versions = projectVersions(backend);
  return {
    dependencies: versions.dependencies,
    devDependencies: withVersions(versions.devDependencies, {
      '@unobase/cli': `^${VERSION}`,
      '@types/node': '^26.0.0',
      typescript: '~6.0.3',
    }),
  };
}

/** pnpm's and Yarn's catalog: every version the root has. */
function catalog(backend: BackendChoice): Record<string, string> {
  const { dependencies, devDependencies } = rootVersions(backend);
  return { ...dependencies, ...devDependencies };
}

function rootPackage(p: NewProject, backend: BackendChoice): string {
  const pm = p.packageManager;
  const versions = rootVersions(backend);
  // With a catalog (pnpm, Yarn), every version is there: the root lists catalog:.
  const spec = (wanted: Record<string, string>) => (catalogFile(pm) ? at(wanted, 'catalog:') : wanted);
  return (
    JSON.stringify(
      {
        name: p.name,
        version: '0.0.0',
        private: true,
        type: 'module',
        engines: { node: '>=26' },
        ...(pm.name === 'npm' ? {} : { packageManager: `${pm.name}@${versionOf(pm.name, pm.version)}` }),
        ...(pm.name === 'pnpm' ? {} : { workspaces: [backend.dir] }),
        scripts: { dev: 'unobase dev', typecheck: `tsc -p ${backend.dir}` },
        dependencies: spec(versions.dependencies),
        devDependencies: spec(versions.devDependencies),
      },
      null,
      2,
    ) + '\n'
  );
}
