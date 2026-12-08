/**
 * `unobase init` (docs/cli.md): the project's Unobase folder, `unobase/`, in the builder's own repository, as
 * `supabase init` makes `supabase/`. Its configuration (unobase.yaml, the app's; unobase-local.yaml, this machine's, with
 * free ports) and its SQL (db/). The backend and the frontend are the builder's, in their own stack: the backend uses
 * the @unobase packages (docs/backend.md).
 *
 * In the Unobase repository, in projects/<name>: the ports after the other projects', and unobase/ an Nx project.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

import { CliError, UNOBASE, unobaseFolder, workspaceRoot } from './project.ts';
import { checkBlock, FIRST_BLOCK, freeBlock, parseBlock, type PortsInUse, repositoryPorts } from './ports.ts';
import { DOCS, type Layout, type NewProject, port } from './template.ts';

export { type Layout, type NewProject, VERSION } from './template.ts';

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
  /** The port block (`--ports 10700`); else the first free one. */
  ports?: string;
  /** Which ports are in use on this machine now (tests give their own). */
  inUse?: PortsInUse;
}

export interface InitResult {
  /** The Unobase folder made. */
  unobase: string;
  project: NewProject;
}

/** The name of the project in `dir`: its package.json's, without a scope, else the folder's; made a valid name. */
function defaultName(dir: string): string {
  let name = basename(dir);
  const pkg = join(dir, 'package.json');
  if (existsSync(pkg)) {
    const declared = (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name;
    if (declared) name = declared.replace(/^@[^/]+\//, '');
  }
  return name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[^a-z]+|-+$/g, '');
}

const numberOf = (block: number) => (block - 10000) / 100;

/** `unobase init` in `dir`: its unobase/ folder. Refused when the folder has a Unobase folder already. */
export function init(dir: string, options: InitOptions = {}): InitResult {
  const existing = unobaseFolder(dir);
  if (existing) throw new CliError(`${dir} has its Unobase folder already: ${basename(existing)}/`);
  const unobase = join(dir, UNOBASE);
  if (existsSync(unobase)) throw new CliError(`${unobase} exists already: move it away, or choose another folder.`);
  const name = options.name ?? defaultName(dir);

  // In the Unobase repository (projects/<name>): its ports after the other projects'.
  const root = workspaceRoot(dir);
  const inRepository = root !== null && dirname(dir) === join(root, 'projects');
  const taken = inRepository ? repositoryPorts(join(root, 'projects')) : new Map<number, string>();
  let block: number;
  if (options.ports) {
    block = parseBlock(options.ports);
    checkBlock(block, taken, options.inUse);
  } else {
    const highest = Math.max(FIRST_BLOCK - 100, ...taken.keys());
    block = freeBlock(taken, options.inUse, inRepository ? highest - (highest % 100) : undefined);
  }
  const project = newProject(name, numberOf(block), inRepository ? 'repository' : 'standalone');
  // The editor's schemas: the repository's, else @unobase/cli's in node_modules.
  const schemas = inRepository
    ? relative(unobase, join(root, 'framework', 'packages', 'cli')).replaceAll('\\', '/')
    : '../node_modules/@unobase/cli';
  const files: Record<string, string> = {
    ...configFiles(project, schemas),
    ...(inRepository ? { 'project.json': nxUnobaseProject(project) } : {}),
    'db/migrations/.gitkeep': '',
    'db/functions/R__1_010_realtime_authorize.sql': REALTIME_AUTHORIZE,
    'db/policies/.gitkeep': '',
    'db/seeds/shared/.gitkeep': '',
    'db/seeds/local/.gitkeep': '',
    'db/seeds/staging/.gitkeep': '',
    'db/seeds/production/.gitkeep': '',
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(unobase, path)), { recursive: true });
    writeFileSync(join(unobase, path), content);
  }
  return { unobase, project };
}

/**
 * The project's configuration, committed, as Spring Boot's: unobase/unobase.yaml, the project and the app's settings,
 * every environment's (a deployment provides its ${NAME}); unobase-local.yaml, what differs on this machine (made-up
 * accounts, its ports), on top. Every value written: the code has none of its own.
 */
export function configFiles(p: NewProject, schemas: string): Record<string, string> {
  return {
    'unobase.yaml': appYaml(p, `${schemas}/config.schema.json`),
    'unobase-local.yaml': localYaml(p, `${schemas}/environment.schema.json`),
  };
}

/** The app as it runs: the project, then every setting; what a deployment provides as ${NAME}. */
function appYaml(p: NewProject, schema: string): string {
  const prefix = p.id.toUpperCase();
  const url = `https://${p.name}.example.com`;
  return `# yaml-language-server: $schema=${schema}
# ${p.name} (${DOCS}/configuration.md): the app as it runs, every environment's settings. A deployment provides the
# \${…} variables (unobase config --env production lists them, ${DOCS}/deployment.md): never a secret in this file.
# An environment's own file next to this one, unobase-<name>.yaml, changes what differs there (unobase-local.yaml: this
# machine). Your editor completes and checks it (the schema above; VS Code: the YAML extension).

project: ${p.name}

app-url: ${url}                # replace the example.com addresses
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
  # require-verified-email: true  # no session before the email address is confirmed
# No smtp: emails are written to the log. With one: email.from, smtp.host, port, username, password, security.
storage:
  type: local                  # or s3 (storage.s3: endpoint, region, bucket, public-bucket, keys)
  max-file-size-mb: 10
  local:
    path: data/storage
realtime:
  retention-hours: 24          # events kept for clients to resume
jobs:
  concurrency: 2               # jobs run at once by each backend
  retention-days: 7            # done and failed jobs kept
`;
}

/** This machine: what differs from unobase.yaml here, its services' made-up accounts and ports. */
function localYaml(p: NewProject, schema: string): string {
  const title = p.name
    .split('-')
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');
  return `# yaml-language-server: $schema=${schema}
# ${p.name} on this machine (${DOCS}/configuration.md): unobase.yaml's settings, with what differs here on top: the
# services' made-up accounts, never a deployment's. A key written empty is unset here. Its ports: unobase init chose
# free ones, change any (two projects never share one).

app-url: http://localhost:${port(p, 0)}        # your frontend
backend-url: http://localhost:${port(p, 0)}    # the same: the frontend forwards the API paths
cors-origins: [http://localhost:${port(p, 0)}]
server:
  port: ${port(p, 1)}
db:
  host: localhost
  port: ${port(p, 2)}
  app-password: ${p.id}_app_local
  migration-password: ${p.id}_owner_local
  ssl: disable
auth:
  secret: ${p.id}_local_auth_secret_not_for_production
  cookie-secure: false                      # plain HTTP here
email:
  from: ${title} <no-reply@${p.name}.localhost>
  smtp:
    host: localhost                         # Mailpit
    port: ${port(p, 6)}
    security: none
storage:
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
  keycloak: ${port(p, 7)}
  admin: ${port(p, 8)}                        # unobase admin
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
 * The project's unobase/ as an Nx project (`<project>-unobase`, in this repository): its settings (unobase.yaml), its
 * SQL (db/), and every command on them. Its backends depend on it: a change to the SQL or the configuration affects
 * them. The project's folder is no Nx project: its parts are (unobase, the backends, the frontends).
 */
function nxUnobaseProject(p: NewProject): string {
  return nxJson({
    name: `${p.name}-unobase`,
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
