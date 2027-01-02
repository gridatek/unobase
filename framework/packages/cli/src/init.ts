/**
 * `unobase init` (docs/get-started/cli.md): run in the project's Unobase folder, which the builder made (`mkdir unobase`,
 * then `cd unobase`), in their own repository, as `supabase init` makes `supabase/`. It writes there the configuration
 * (unobase.yaml, the app's; unobase-local.yaml, this machine's, with free ports) and the SQL (db/); it makes no folder
 * of its own. The backend and the frontend are the builder's, in their own stack: the backend uses the @unobase packages
 * (docs/get-started/backend.md).
 *
 * In the Unobase repository, in projects/<name>/unobase: the ports after the other projects'. With Nx, @unobase/nx makes
 * the folder an Nx project (docs/get-started/cli.md, "Nx"): no project.json written.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { DOCS } from '@unobase/core/settings';

import { CONFIG_FILES } from './config.ts';
import { flywayArchive } from './flyway.ts';
import { readPackage } from './package-manager.ts';
import { CliError, unobaseFolder, workspaceRoot } from './project.ts';
import {
  checkBlock,
  FIRST_BLOCK,
  freeBlock,
  monorepoPorts,
  monorepoRoot,
  parseBlock,
  type PortsInUse,
  repositoryPorts,
} from './ports.ts';
import { type Layout, type NewProject, port } from './template.ts';

export type { Layout, NewProject } from './template.ts';

const NAME = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;

export function newProject(name: string, number: number, layout: Layout = 'repository'): NewProject {
  if (!NAME.test(name) || name.includes('--')) {
    throw new CliError(
      `The project name must be 2 to 32 lowercase letters, digits and single dashes, starting with a letter: ${name}` +
        ' (--name <name>)',
    );
  }
  return { name, id: name.replaceAll('-', '_'), number, layout };
}

export interface InitOptions {
  /** The project's name: `--name`, else its package.json's (without a scope), else its folder's. */
  name?: string;
  /** The base port, the first of the block (`--base-port 10700`); else the first free block. */
  basePort?: string;
  /** Which ports are in use on this machine now (tests give their own). */
  inUse?: PortsInUse;
  /** This machine's system (tests give their own): Linux on arm64 has no Flyway download, so Docker migrates here. */
  system?: { platform: string; arch: string };
}

export interface InitResult {
  /** The Unobase folder: the one init ran in. */
  unobase: string;
  project: NewProject;
}

/** The name of the project in `dir`: its package.json's, without a scope, else the folder's; made a valid name. */
function defaultName(dir: string): string {
  let name = basename(dir);
  const declared = readPackage(dir)?.name;
  if (declared) name = declared.replace(/^@[^/]+\//, '');
  return name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[^a-z]+|-+$/g, '');
}

const numberOf = (block: number) => (block - 10000) / 100;

/** The nearest folder at or above `dir` where @unobase/cli is installed (node_modules/@unobase/cli); null if none. */
function cliInstalled(dir: string): string | null {
  for (let current = resolve(dir); ; current = dirname(current)) {
    if (existsSync(join(current, 'node_modules', '@unobase', 'cli'))) return current;
    if (dirname(current) === current) return null;
  }
}

/** Whether `dir` is a project's folder, or in one: a package.json or a repository, at or above it. */
function inProject(dir: string): boolean {
  for (let current = dir; ; current = dirname(current)) {
    if (existsSync(join(current, 'package.json')) || existsSync(join(current, '.git'))) return true;
    if (dirname(current) === current) return false;
  }
}

/** Whether Flyway publishes its command line for this system (flyway.ts' archives): not for Linux on arm64. */
function flywayDownloads(system: { platform: string; arch: string }): boolean {
  try {
    flywayArchive(system.platform, system.arch, false);
    return true;
  } catch {
    return false;
  }
}

/**
 * `unobase init` in `cwd`, the Unobase folder, made by the builder: empty (but for hidden files). Its parent is the
 * project folder, which has one Unobase folder.
 */
export function init(cwd: string, options: InitOptions = {}): InitResult {
  const unobase = resolve(cwd);
  const dir = dirname(unobase);
  const name = basename(unobase);
  if (name.startsWith('.') || name === 'node_modules') {
    throw new CliError(
      `${name}: unobase.yaml goes in a folder of the project's, not in node_modules or a folder starting with a dot; ` +
        'make another one.',
    );
  }
  const here = CONFIG_FILES.find((file) => existsSync(join(unobase, file)));
  if (here) throw new CliError(`This folder is a Unobase folder already: ${here}.`);
  const sibling = unobaseFolder(dir);
  if (sibling) {
    const file = CONFIG_FILES.find((f) => existsSync(join(sibling, f)))!;
    throw new CliError(
      `${basename(dir)} is a Unobase project already: ${basename(sibling)}/${file} (one unobase.yaml per project).`,
    );
  }
  // A repository's root (git init, then unobase init): not a Unobase folder, its parent isn't the project.
  if (existsSync(join(unobase, '.git'))) {
    throw new CliError(
      "This folder is a repository's root (.git): unobase init writes in the project's Unobase folder, made first: " +
        'mkdir unobase, then cd unobase, and run it there.',
    );
  }
  const contents = readdirSync(unobase).filter((entry) => !entry.startsWith('.'));
  if (contents.length > 0) {
    throw new CliError(
      `This folder has files already (${contents.slice(0, 3).join(', ')}${contents.length > 3 ? '…' : ''}): unobase ` +
        'init writes unobase.yaml, unobase-local.yaml and db/ in the folder it runs in. Make one for them ' +
        '(mkdir unobase, then cd unobase) and run it there.',
    );
  }
  // A new project's folder, still empty: the folder above would be the project, with all that is in it.
  if (name !== 'unobase' && !inProject(dir)) {
    throw new CliError(
      `${dir} would be the project: it has no package.json, and is in no Git repository. If ${name} is the project, make ` +
        `its Unobase folder (mkdir unobase, then cd unobase) and run it there; if ${basename(dir)} is, run npm init in it first.`,
    );
  }
  const projectName = options.name ?? defaultName(dir);

  // In the Unobase repository (projects/<name>): its ports after the other projects'. In a monorepo (Nx, Turborepo,
  // workspaces), else in the repository where @unobase/cli is installed: none of the other Unobase projects' ports.
  const root = workspaceRoot(dir);
  const inRepository = root !== null && dirname(dir) === join(root, 'projects');
  const monorepo = inRepository ? null : monorepoRoot(dir);
  const repository = monorepo ?? cliInstalled(dir) ?? dir;
  const taken = inRepository ? repositoryPorts(join(root, 'projects')) : monorepoPorts(repository);
  let block: number;
  if (options.basePort) {
    block = parseBlock(options.basePort);
    checkBlock(block, taken, options.inUse);
  } else {
    const highest = Math.max(FIRST_BLOCK - 100, ...taken.keys());
    block = freeBlock(taken, options.inUse, inRepository ? highest - (highest % 100) : undefined);
  }
  const project = newProject(projectName, numberOf(block), inRepository ? 'repository' : 'standalone');
  // The editor's schemas: the repository's, else @unobase/cli's in node_modules (the monorepo's, else where it is
  // installed), however deep the Unobase folder.
  const schemas = (
    inRepository
      ? relative(unobase, join(root, 'framework', 'packages', 'cli'))
      : relative(unobase, join(repository, 'node_modules', '@unobase', 'cli'))
  ).replaceAll('\\', '/');
  const files: Record<string, string> = {
    ...configFiles(project, schemas, flywayDownloads(options.system ?? process)),
    // What the commands write on this machine: the uploaded files.
    '.gitignore': gitignore(join(unobase, '.gitignore')),
    'db/migrations/.gitkeep': '',
    'db/functions/.gitkeep': '',
    'db/seeds/shared/.gitkeep': '',
    'db/seeds/local/.gitkeep': '',
    'db/seeds/staging/.gitkeep': '',
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(unobase, path)), { recursive: true });
    writeFileSync(join(unobase, path), content);
  }
  return { unobase, project };
}

/** The folder's .gitignore, with data/: the lines it has already stay. */
function gitignore(file: string): string {
  const lines = existsSync(file) ? readFileSync(file, 'utf8').trimEnd() : '';
  if (/^\/?data\/?$/m.test(lines)) return `${lines}\n`;
  return `${lines && `${lines}\n`}# Written on this machine by the unobase commands and the backend: uploaded files, generated settings.\ndata/\n`;
}

/**
 * The project's configuration, committed, as Spring Boot's: unobase/unobase.yaml, the project and the app's settings,
 * every environment's (a deployment provides its ${NAME}); unobase-local.yaml, what differs on this machine (made-up
 * accounts, its ports), on top. Every value written: the code has none of its own.
 */
function configFiles(p: NewProject, schemas: string, downloads = true): Record<string, string> {
  return {
    'unobase.yaml': appYaml(p, `${schemas}/config.schema.json`),
    'unobase-local.yaml': localYaml(p, `${schemas}/environment.schema.json`, downloads),
  };
}

/** The app as it runs: the project, then every setting; what a deployment provides as ${NAME}. */
function appYaml(p: NewProject, schema: string): string {
  const prefix = p.id.toUpperCase();
  const url = `https://${p.name}.example.com`;
  return `# yaml-language-server: $schema=${schema}
# ${p.name}: the app as it runs, every environment's settings. A deployment provides the \${…} variables (unobase config
# --env production lists them): never a secret in this file. An environment's own file next to this one,
# unobase-<name>.yaml, changes what differs there (unobase-local.yaml: this machine). Your editor completes and checks
# it (the schema above; VS Code: the YAML extension).
# ${DOCS}/get-started/configuration.md

project: ${p.name}
default-locale: en             # the whole app's, when a user has none (${DOCS}/features/translations.md)

# Your apps, their names yours (${DOCS}/get-started/configuration.md)
apps:
  web:
    type: fullstack                # one server for the pages and the API; apart: a frontend and a backend, two apps
    url: ${url}   # replace the example.com addresses
    port: \${PORT:3000}             # the platform's PORT, if it gives one
    max-body-size-kb: 1024         # the largest request body, 1 MB; files: storage.max-file-size-mb
    function-timeout-seconds: 30   # how long a query may run, in /api/rpc and your routes; longer work: a background job
    config-dir: ../build           # your build's folder: unobase backend-config writes the server's config.yaml there
    # client-address-header: cf-connecting-ip   # behind a proxy: the header with the visitor's address (Cloudflare: this one)
db:
  host: db.example.com
  port: 5432
  name: ${p.id}
  app-user: ${p.id}_app
  app-password: \${${prefix}_DB_APP_PASSWORD}
  migration-user: ${p.id}_owner
  migration-password: \${${prefix}_DB_MIGRATION_PASSWORD}
  ssl: verify-full             # the server's certificate is checked (${DOCS}/deploy/hosted-postgres.md)
  pool-size: 10
migrate:
  runner: download              # how unobase migrate runs Flyway: its command line, downloaded once for the machine;
                                # or docker (its image, where Flyway has no download: Linux on arm64)
auth:
  mode: default
  secret: \${${prefix}_AUTH_SECRET}
  cookie-secure: true
  rate-limit:                   # requests a minute per address
    enabled: true
    login: 10                     # login attempts
    signup: 5                     # accounts made and emails asked
    authorize: 30                 # an app's logins (the login server)
    token: 20                     # tokens made and refreshed
    userinfo: 60                  # the user read by apps
  password-login: true
  # require-verified-email: true  # no session before the email address is confirmed
# email:                        # without smtp, a deployment sends no email
#   from: ${p.name} <no-reply@example.com>
#   built-in:
#     ub-verification:
#       subject: Welcome to ${p.name}
#       text: "Confirm your address at {{ link }}"
#       html-file: emails/verification.html   # or use html: | for inline HTML
#   smtp:
#     host: smtp.example.com
#     port: 587
#     username: \${${prefix}_SMTP_USERNAME}
#     password: \${${prefix}_SMTP_PASSWORD}
#     security: starttls       # or tls (port 465); none: Mailpit only
storage:
  type: local                  # or s3 (storage.s3: endpoint, region, bucket, public-bucket, keys)
  max-file-size-mb: 10
  local:
    path: data/storage           # from this folder: unobase/data/storage (keep data/ out of Git)
realtime:
  retention-hours: 24          # saved messages kept for apps that come back
jobs:
  concurrency: 2               # jobs run at once by each backend
  timeout-seconds: 900         # a job that takes longer is stopped, and tried again
  retention-days: 7            # done and failed jobs kept
`;
}

/** This machine: what differs from unobase.yaml here, its services' made-up accounts and ports. */
function localYaml(p: NewProject, schema: string, downloads: boolean): string {
  const title = p.name
    .split('-')
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');
  return `# yaml-language-server: $schema=${schema}
# ${p.name} on this machine: unobase.yaml's settings, with what differs here on top: the services' made-up accounts,
# never a deployment's. A key written empty is unset here. Its ports: unobase init chose free ones, change any (two
# projects never share one).
# ${DOCS}/get-started/configuration.md

apps:
  web:
    url: http://localhost:${port(p, 0)}
    port: ${port(p, 0)}
    config-dir: ..                          # this machine's config.yaml goes next to unobase/
db:
  host: localhost
  port: ${port(p, 2)}
  app-password: ${p.id}_app_local
  migration-password: ${p.id}_owner_local
  ssl: disable
${downloads ? '' : `migrate:
  runner: docker                            # Flyway has no download for Linux on arm64: its image, here
`}auth:
  secret: ${p.id}_local_auth_secret_not_for_production
  cookie-secure: false                      # plain HTTP here
  rate-limit:
    enabled: false                          # this machine's browsers share one address
email:
  from: ${title} <no-reply@${p.name}.localhost>
  smtp:
    host: localhost                         # Mailpit
    port: ${port(p, 6)}                         # services.mailpit-smtp
    username:                               # empty: Mailpit has no login, unobase.yaml's server may
    password:
    security: none
storage:
  public-url:                               # empty uses the backend. For RustFS use http://localhost:${port(p, 3)}/${p.name}-public
  s3:                                       # with type: s3, here: RustFS
    endpoint: http://localhost:${port(p, 3)}
    region: us-east-1
    bucket: ${p.name}
    public-bucket: ${p.name}-public
    access-key: ${p.id}_s3_local
    secret-key: ${p.id}_s3_local_secret
    path-style: true
    create-bucket: true
services:                                   # this machine's other services
  s3-console: ${port(p, 4)}
  mailpit: ${port(p, 5)}                      # its page, the emails
  mailpit-smtp: ${port(p, 6)}                 # its SMTP server, email.smtp.port here
  keycloak: ${port(p, 7)}
`;
}
