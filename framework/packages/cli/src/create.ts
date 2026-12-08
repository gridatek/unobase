/**
 * `unobase create <name>` (docs/cli.md): a new project, backend only. The frontend is the developer's, with the
 * TypeScript client. Two layouts:
 * - in the Unobase repository: projects/<name>, with the next free ports (after the other projects'), built with
 *   the repository's framework;
 * - anywhere else (standalone): <name>/, its own repository, using the @unobase packages from npm.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  type BackendChoice,
  backendFiles,
  unobaseProjectName,
  DEFAULT_BACKEND,
  FRAMEWORK_NAMES,
  projectVersions,
  withVersions,
} from './backend.ts';
import { addToYaml, at, catalogFile } from './catalog.ts';
import { command, NPM, type PackageManager, unobaseCommand, versionOf } from './package-manager.ts';
import { CliError } from './project.ts';
import { checkBlock, FIRST_BLOCK, freeBlock, parseBlock, type PortsInUse, repositoryPorts } from './ports.ts';
import { DOCS, type Layout, type NewProject, port, VERSION } from './template.ts';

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

/** How `create` chooses the port block: the developer's (--ports), else the first free one. */
export interface PortsChoice {
  ports?: string;
  /** Which ports are in use on this machine now (tests give their own). */
  inUse?: PortsInUse;
}

/** The block of a new project: `ports` if given, checked; else the first free one after `taken`'s highest. */
function chooseBlock(taken: Map<number, string>, choice: PortsChoice, after?: number): number {
  if (choice.ports) {
    const block = parseBlock(choice.ports);
    checkBlock(block, taken, choice.inUse);
    return block;
  }
  return freeBlock(taken, choice.inUse, after);
}

const numberOf = (block: number) => (block - 10000) / 100;

/** The project's files, by path relative to its folder (the starter SQL is copied separately). */
export function projectFiles(p: NewProject, backend: BackendChoice = DEFAULT_BACKEND): Record<string, string> {
  const files: Record<string, string> = {
    // The project's configuration: unobase.yaml, and each environment's file.
    ...configFiles(p, backend.dir),
    ...(p.layout === 'repository'
      ? { 'unobase/project.json': nxUnobaseProject(p) }
      : {
          'package.json': rootPackage(p, backend),
          // Yarn's own files: its install state, its cache when local.
          '.gitignore': `node_modules/\ndist/\n${p.packageManager.name === 'yarn' ? '.yarn/\n' : ''}`,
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
    'unobase/db/migrations/.gitkeep': '',
    'unobase/db/functions/R__1_010_realtime_authorize.sql': REALTIME_AUTHORIZE,
    'unobase/db/policies/.gitkeep': '',
    'unobase/db/seeds/shared/.gitkeep': '',
    'unobase/db/seeds/local/.gitkeep': '',
    'unobase/db/seeds/staging/.gitkeep': '',
    'unobase/db/seeds/production/.gitkeep': '',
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
export function createProject(
  root: string,
  name: string,
  backend: BackendChoice = DEFAULT_BACKEND,
  ports: PortsChoice = {},
): CreateResult {
  const projectsDir = join(root, 'projects');
  const dir = join(projectsDir, name);
  if (existsSync(dir)) throw new CliError(`projects/${name} already exists.`);
  const taken = repositoryPorts(projectsDir);
  const highest = Math.max(FIRST_BLOCK - 100, ...taken.keys());
  const block = chooseBlock(taken, ports, highest - (highest % 100));
  const project = newProject(name, numberOf(block));
  writeProject(dir, project, backend);
  return { dir, project, changed: [addWorkspace(root, `projects/${name}/${backend.dir}`)] };
}

/**
 * Creates <name>/ in `parent`: a project in its own repository, using the @unobase packages from npm. Its port block:
 * the first one whose ports are free on this machine now (the developer's other projects, if running), or --ports.
 */
export function createStandalone(
  parent: string,
  name: string,
  backend: BackendChoice = DEFAULT_BACKEND,
  packageManager: PackageManager = NPM,
  ports: PortsChoice = {},
): CreateResult {
  const dir = join(parent, name);
  if (existsSync(dir)) throw new CliError(`${name} already exists.`);
  const project = newProject(name, numberOf(chooseBlock(new Map(), ports)), 'standalone', packageManager);
  writeProject(dir, project, backend);
  return { dir, project, changed: [] };
}

/** Writes the project's files. Its unobase/db/ starts with its own SQL only: the framework's is applied first, from the
 * framework's package (docs/migrations.md). */
function writeProject(dir: string, project: NewProject, backend: BackendChoice): void {
  const files = projectFiles(project, backend);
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

/**
 * The project's configuration, committed: unobase/unobase.yaml (the project) and one file per environment,
 * unobase-<name>.yaml (as Spring Boot's application-<profile>.yaml). Every value written, in every environment: the
 * code has none of its own. local: this machine's (made-up accounts, its ports); staging and production: their secrets
 * as ${NAME} the deployment provides.
 */
export function configFiles(p: NewProject, backendDir = DEFAULT_BACKEND.dir): Record<string, string> {
  const schemas = p.layout === 'repository' ? '../../../framework/packages/cli' : '../node_modules/@unobase/cli';
  const header = (lines: string) =>
    `# yaml-language-server: $schema=${schemas}/environment.schema.json
${lines}# Your editor completes and checks it (the schema above; VS Code: the YAML extension). A value may come from a
# variable: \${NAME}, or \${NAME:default}. A UB_ variable wins over its key: storage.s3.bucket is UB_STORAGE_S3_BUCKET.

`;
  return {
    'unobase/unobase.yaml': `# yaml-language-server: $schema=${schemas}/config.schema.json
# ${p.name} (${DOCS}/configuration.md). Each environment is in its own file next to this one, unobase-<name>.yaml,
# complete on its own and named like its db/seeds/<name>/ folder; the backend runs with the one UB_ENV names. All in
# this file works too: environments: { local: …, production: … }.

project: ${p.name}
${
  backendDir === DEFAULT_BACKEND.dir
    ? ''
    : `# The backend unobase dev runs.
backend: ${backendDir}
`
}`,
    'unobase/unobase-local.yaml': localYaml(p, header),
    'unobase/unobase-staging.yaml': deployedYaml(p, 'staging', header),
    'unobase/unobase-production.yaml': deployedYaml(p, 'production', header),
  };
}

/** What every environment runs with, the same unless changed: the limits and the background work. */
const COMMON = `realtime:
  retention-hours: 24          # events kept for clients to resume
jobs:
  concurrency: 2               # jobs run at once by each backend
  retention-days: 7            # done and failed jobs kept
`;

/** This machine: every value the backend and its services run with. */
function localYaml(p: NewProject, header: (lines: string) => string): string {
  const title = p.name
    .split('-')
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');
  return `${header(`# ${p.name} on this machine (${DOCS}/configuration.md): every value the backend and its services (Docker
# Compose) run with, made-up accounts, never a deployment's. Its ports: unobase create chose free ones, change any (two
# projects never share one).
`)}app-url: http://localhost:${port(p, 0)}        # your frontend
backend-url: http://localhost:${port(p, 0)}    # the same: the frontend forwards the API paths
cors-origins: [http://localhost:${port(p, 0)}]
server:
  port: ${port(p, 1)}
db:
  host: localhost
  port: ${port(p, 2)}
  name: ${p.id}
  app-user: ${p.id}_app
  app-password: ${p.id}_app_local
  migration-user: ${p.id}_owner
  migration-password: ${p.id}_owner_local
  ssl: disable
  pool-size: 10
auth:
  mode: default
  secret: ${p.id}_local_auth_secret_not_for_production
  cookie-secure: false                      # plain HTTP here
  rate-limit: true
  password-login: true
  # require-verified-email: true            # no session before the email address is confirmed
email:
  from: ${title} <no-reply@${p.name}.localhost>
  smtp:
    host: localhost                         # Mailpit
    port: ${port(p, 6)}
    security: none
storage:
  type: local                               # or s3 (here: RustFS)
  max-file-size-mb: 10
  local:
    path: data/storage
  s3:
    endpoint: http://localhost:${port(p, 3)}  # RustFS
    region: us-east-1
    bucket: ${p.name}
    public-bucket: ${p.name}-public
    access-key: ${p.id}_s3_local
    secret-key: ${p.id}_s3_local_secret
    path-style: true
    create-bucket: true
${COMMON}services:                                   # this machine's other services
  s3-console: ${port(p, 4)}
  mailpit: ${port(p, 5)}                      # its page, the emails
  keycloak: ${port(p, 7)}
  admin: ${port(p, 8)}                        # unobase admin
`;
}

/** A deployment: only what is written; its secrets as ${NAME}. */
function deployedYaml(p: NewProject, name: string, header: (lines: string) => string): string {
  const prefix = p.id.toUpperCase();
  const url = `https://${name === 'production' ? '' : `${name}.`}${p.name}.example.com`;
  return `${header(`# ${p.name}'s ${name} (${DOCS}/configuration.md): only what is written here. Replace the example.com addresses;
# the deployment provides the \${…} variables (unobase config --env ${name} lists them, ${DOCS}/deployment.md). Never a
# secret in this file.
`)}app-url: ${url}
backend-url: ${url}
server:
  port: \${PORT:8080}           # the platform's PORT, if it gives one
db:
  host: db.example.com
  port: 5432
  name: ${p.id}
  app-user: ${p.id}_app
  app-password: \${${prefix}_DB_APP_PASSWORD}
  migration-user: ${p.id}_owner
  migration-password: \${${prefix}_DB_MIGRATION_PASSWORD}
  ssl: require
  pool-size: 10
auth:
  mode: default
  secret: \${${prefix}_AUTH_SECRET}
  cookie-secure: true
  rate-limit: true
  password-login: true
# No smtp: emails are written to the log. With one: email.from, smtp.host, port, username, password, security.
storage:
  type: local
  max-file-size-mb: 10
  local:
    path: data/storage
${COMMON}`;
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
 * The project's unobase/ as an Nx project (`<project>-unobase`, in this repository): its settings (unobase.yaml), its
 * SQL (db/), and every command on them. Its backends depend on it: a change to the SQL or the configuration affects
 * them. The project's folder is no Nx project: its parts are (unobase, the backends, the frontends).
 */
function nxUnobaseProject(p: NewProject): string {
  return nxJson({
    name: unobaseProjectName(p),
    $schema: '../../../node_modules/nx/schemas/project-schema.json',
    projectType: 'library',
    tags: [`project:${p.name}`, 'type:unobase'],
    targets: {
      up: unobaseTarget(p, 'up'),
      down: unobaseTarget(p, 'down'),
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

A [Unobase](https://github.com/klagrida/unobase) project: the backend in \`${backend.dir}/\` (${FRAMEWORK_NAMES[backend.framework]}, with the pieces ${backend.pieces.join(', ') || 'none'}), and the database in \`unobase/db/\`. Created
by \`unobase create\` (${DOCS}/cli.md). Needs Node 26 and Docker.

## Run it

\`\`\`bash
${install}${ub} dev        # PostgreSQL, storage and Mailpit in Docker, the migrations, then the backend
\`\`\`

- API: http://localhost:${port(p, 1)} (documentation: http://localhost:${port(p, 1)}/docs)
- Emails: http://localhost:${port(p, 5)} (Mailpit)
- Your frontend: http://localhost:${port(p, 0)} is expected (\`unobase/unobase-local.yaml\` has the ports); call the API with the TypeScript client, \`@unobase/client\` (${DOCS}/client.md).

## Add to it

- A table: \`${ub} new migration create_invoices\`, then \`${ub} migrate\`.
- An API function: \`${ub} new function list_invoices\` (exposed at \`POST /rpc/list_invoices\`).
- Row-level security: \`${ub} new policy invoices\`.
- Your own endpoints: describe them in the backend's \`openapi.yaml\`, write them in its \`src/\`.

The backend is yours too: generated once, the framework updates its packages (\`@unobase/core\`, \`@unobase/<piece>\`), never its files. The SQL in \`unobase/db/\` is yours. The framework's (auth, storage, realtime, jobs, email) comes with \`@unobase/core\` and is applied first (${DOCS}/migrations.md).
`;
}

const REALTIME_AUTHORIZE = `-- Who may subscribe to which realtime channel (docs/realtime.md, "Channels"). Run by the backend as the user, so RLS
-- applies. The \`user\` channel (the user's own events) is handled by the backend and always allowed; anything this
-- function doesn't accept is refused. Add your channels, e.g.
--   WHEN channel ~ '^room:[a-z0-9-]+$' THEN ub_auth.user_id() IS NOT NULL
CREATE OR REPLACE FUNCTION protected.realtime_authorize(channel text)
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
 * workspaces are here, pnpm's in pnpm-workspace.yaml; with pnpm and Yarn, `packageManager` says which.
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
