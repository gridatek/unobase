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
  unobaseProjectName,
  DEFAULT_BACKEND,
  FRAMEWORK_NAMES,
  projectVersions,
  withVersions,
} from './backend.ts';
import { addToYaml, at, catalogFile } from './catalog.ts';
import { command, NPM, type PackageManager, unobaseCommand, versionOf } from './package-manager.ts';
import { CONFIG_FILES, parseConfig } from './config.ts';
import { CliError, unobaseFolder } from './project.ts';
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

/**
 * The next free project number: one more than the highest used by projects/* (the ports of their
 * unobase/unobase.yaml, as the demo's 10100 is number 1).
 */
export function nextProjectNumber(projectsDir: string): number {
  let max = 0;
  if (existsSync(projectsDir)) {
    for (const entry of readdirSync(projectsDir)) {
      let folder: string | null = null;
      try {
        folder = unobaseFolder(join(projectsDir, entry));
      } catch {
        continue; // Two of them: its own command says why.
      }
      const config = folder && CONFIG_FILES.map((name) => join(folder, name)).find((f) => existsSync(f));
      if (!config) continue;
      let port = 0;
      try {
        port = Number((parseConfig(readFileSync(config, 'utf8')) as { ports?: unknown } | null)?.ports);
      } catch {
        continue; // Not readable: its own command says why.
      }
      if (port >= 10100) max = Math.max(max, Math.floor((port - 10000) / 100));
    }
  }
  if (max >= 554) throw new CliError('No port block left (the last one is 65400-65499).');
  return max + 1;
}

/** The project's files, by path relative to its folder (the starter SQL is copied separately). */
export function projectFiles(p: NewProject, backend: BackendChoice = DEFAULT_BACKEND): Record<string, string> {
  const files: Record<string, string> = {
    // The project's settings: unobase writes unobase/.env from them.
    'unobase/unobase.yaml': unobaseYaml(p, backend.dir),
    ...(p.layout === 'repository'
      ? { 'unobase/project.json': nxUnobaseProject(p) }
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
 * (10100-10199), as nothing tells which blocks the developer's other projects use; unobase.yaml's ports changes them.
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
 * The project's settings: unobase/unobase.yaml, committed. For local, the CLI works out the rest (src/config.ts) and
 * writes unobase/.env; the other environments list theirs.
 */
export function unobaseYaml(p: NewProject, backendDir = DEFAULT_BACKEND.dir): string {
  const schema =
    p.layout === 'repository'
      ? '../../../framework/packages/cli/config.schema.json'
      : '../node_modules/@unobase/cli/config.schema.json';
  const host = (name: string) => `https://${name === 'production' ? '' : `${name}.`}${p.name}.example.com`;
  const environment = (name: string) => `  ${name}:
    secrets: [UB_DB_APP_PASSWORD, UB_DB_MIGRATION_PASSWORD, UB_AUTH_SECRET]
    settings:
      # UB_APP_URL: ${host(name)}
      # UB_CORS_ORIGINS: ${host(name)}
      # UB_DB_HOST: db.example.com
      # UB_DB_NAME: ${p.id}
      # UB_DB_APP_USER: ${p.id}_app
      # UB_DB_MIGRATION_USER: ${p.id}_owner
`;
  return `# yaml-language-server: $schema=${schema}
# ${p.name}'s settings (${DOCS}/configuration.md): the one file to edit. Committed: never a secret in it.
# For this machine, unobase works out the rest from the name and the ports, and writes unobase/.env (gitignored), which
# the backend and Docker read: every unobase command rewrites it. Every value is read as written, as text.

project: ${p.name}
# The project's 100 ports, from this one: frontend +0 (yours), backend +1, PostgreSQL +2, S3 +3 (console +4),
# Mailpit +5 (SMTP +6), Keycloak +7, admin +8.
ports: ${port(p, 0)}
${backendDir === DEFAULT_BACKEND.dir ? '' : `# The backend unobase dev runs.\nbackend: ${backendDir}\n`}
# Every environment's settings, by the names the backend reads (${DOCS}/configuration.md).
settings:
  # UB_STORAGE_TYPE: s3                    # the files in S3 (on this machine: RustFS)
  # UB_AUTH_REQUIRE_VERIFIED_EMAIL: true   # no session before the email address is confirmed

# Each environment's own, after settings, named like its unobase/db/seeds/<name>/ folder. Only local gets the
# worked-out values (ports, accounts, Mailpit); another has only what is written here, and its secrets come from its own
# store. unobase env --env <name> prints its settings for the deployment, and says what is missing
# (${DOCS}/deployment.md).
environments:
  local:
    settings:

${environment('staging')}
${environment('production')}`;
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
 * SQL (db/), and every command on them; `env` writes unobase/.env, before the backends' serve. Its backends depend on it: a change to the SQL or the environment
 * affects them. The project's folder is no Nx project: its parts are (unobase, the backends, the frontends).
 */
function nxUnobaseProject(p: NewProject): string {
  return nxJson({
    name: unobaseProjectName(p),
    $schema: '../../../node_modules/nx/schemas/project-schema.json',
    projectType: 'library',
    tags: [`project:${p.name}`, 'type:unobase'],
    targets: {
      env: unobaseTarget(p, 'env'),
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
- Your frontend: http://localhost:${port(p, 0)} is expected (\`ports\` in \`unobase/unobase.yaml\` changes them); call the API with the TypeScript client, \`@unobase/client\` (${DOCS}/client.md).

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
