/**
 * The project's configuration (docs/configuration.md): `unobase.yaml`, in its Unobase folder (`unobase/` by default).
 * One block per environment, complete on its own (nothing shared), by topic in lowercase:
 *
 *     environments:
 *       production:
 *         app-url: https://shop.example.com
 *         db:
 *           host: db.example.com
 *           app-password: ${SHOP_DB_APP_PASSWORD}
 *
 * Each key has one environment variable, by a rule: `UB_` + the key in uppercase, dots and dashes as underscores
 * (`storage.s3.bucket`: `UB_STORAGE_S3_BUCKET`). A variable wins over the file. `${NAME}` and `${NAME:default}` take a
 * value from the environment: secrets, and what the platform gives.
 *
 * The catalog below lists every setting: the backend reads them, the editor schema and the docs come from it.
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { parse } from 'yaml';

export type Env = Readonly<Record<string, string | undefined>>;

/** Thrown when settings are missing or invalid; lists every problem at once. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Unobase: invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

export interface Setting {
  /** Its key in unobase.yaml, e.g. `storage.s3.bucket`. */
  key: string;
  /** `list`: a YAML list in the file; comma-separated in a variable. */
  type: 'string' | 'boolean' | 'integer' | 'list';
  /** Its allowed values. */
  values?: readonly string[];
  /** Its default, when it has one that doesn't depend on another setting. */
  default?: string;
  minimum?: number;
  maximum?: number;
  /** What it does, for the editor and the docs. */
  description: string;
  /** Only in environments.local: a service on this machine, not the backend's. */
  local?: boolean;
}

const s = (key: string, type: Setting['type'], description: string, more: Partial<Setting> = {}): Setting => ({
  key,
  type,
  description,
  ...more,
});

const PORT = { minimum: 0, maximum: 65535 };

const PROVIDER_NAMES: Record<string, string> = {
  google: 'Google',
  microsoft: 'Microsoft',
  github: 'GitHub',
  facebook: 'Facebook',
};

/** Every setting, in the order of the docs. */
export const SETTINGS: readonly Setting[] = [
  s('app-url', 'string', "The frontend's URL, e.g. https://app.example.com: the links in emails, passkeys. Required."),
  s(
    'backend-url',
    'string',
    "The API's public URL, where login providers send users back. Default: app-url (the frontend forwards the API paths).",
  ),
  s('cors-origins', 'list', 'Frontends on another origin allowed to call the API with the session cookie.'),
  s('server.port', 'integer', "The backend's HTTP port.", { default: '8080', ...PORT }),

  s('db.host', 'string', "The database server's host.", { default: 'localhost' }),
  s('db.port', 'integer', "The database server's port.", { default: '5432', ...PORT }),
  s('db.name', 'string', 'The database. Required.'),
  s('db.app-user', 'string', 'The account the backend runs as (never the owner). Required.'),
  s('db.app-password', 'string', "The backend's account's password: ${…}. Required."),
  s('db.migration-user', 'string', "The account migrations run as: the owner of the project's objects."),
  s('db.migration-password', 'string', "The migrations' account's password: ${…}."),
  s(
    'db.ssl',
    'string',
    'TLS to the database: disable, require (encrypted), verify-full (and the certificate checked).',
    { values: ['disable', 'require', 'verify-full'], default: 'disable' },
  ),
  s('db.pool-size', 'integer', 'Connections the backend keeps open.', { default: '10', minimum: 1, maximum: 1000 }),

  s('auth.mode', 'string', 'default: the app has its accounts. external: a login server has them (auth.external).', {
    values: ['default', 'external'],
    default: 'default',
  }),
  s('auth.secret', 'string', 'Signs the cookies and tokens, at least 32 characters: ${…}. Required in default mode.'),
  s('auth.cookie-secure', 'boolean', 'HTTPS-only session cookie. Default: false in dev mode, true otherwise.'),
  s('auth.rate-limit', 'boolean', 'Limits per address on logins and signups. false: for tests only.', {
    default: 'true',
  }),
  s('auth.require-verified-email', 'boolean', 'No session before the email address is confirmed.', {
    default: 'false',
  }),
  s('auth.password-login', 'boolean', 'Email and password login.', { default: 'true' }),
  s('auth.email-login.enabled', 'boolean', 'Login with a code sent by email (docs/passwordless.md).', {
    default: 'false',
  }),
  s('auth.email-login.signup', 'boolean', 'An email login for an unknown address creates the account.', {
    default: 'true',
  }),
  s('auth.passkeys.enabled', 'boolean', 'Passkeys (docs/passwordless.md).', { default: 'false' }),
  s('auth.passkeys.rp-id', 'string', "The domain passkeys belong to: app-url's host (default) or a parent domain."),
  s('auth.passkeys.rp-name', 'string', "The app's name devices show. Default: rp-id."),
  s('auth.two-factor.enabled', 'boolean', 'Two-factor authentication (docs/two-factor.md).', { default: 'false' }),
  s('auth.two-factor.issuer', 'string', "The name authenticator apps show. Default: app-url's host."),
  s('auth.two-factor.required-roles', 'list', 'Users with one of these roles must use two-factor authentication.'),
  s('auth.login-server', 'boolean', "This app is the company's login server too (docs/login-server.md).", {
    default: 'false',
  }),
  s('auth.external.issuer', 'string', "external mode: the login server's issuer, where its discovery document is."),
  s('auth.external.audience', 'string', 'external mode: the tokens must be made for this API.'),
  s('auth.external.client-id', 'string', "external mode: the frontend's public client at the login server."),
  s(
    'auth.external.roles-claim',
    'string',
    "external mode: where the token has the user's roles, e.g. realm_access.roles.",
  ),
  s('auth.external.scope', 'string', 'external mode: what the frontend asks the login server for.', {
    default: 'openid email profile',
  }),
  ...['google', 'microsoft', 'github', 'facebook'].flatMap((p) => [
    s(`auth.providers.${p}.client-id`, 'string', `Login with ${PROVIDER_NAMES[p]}: the OAuth client's id.`),
    s(
      `auth.providers.${p}.client-secret`,
      'string',
      `Login with ${PROVIDER_NAMES[p]}: the OAuth client's secret: \${…}.`,
    ),
  ]),
  s('auth.providers.microsoft.tenant', 'string', 'common, consumers, organizations or a tenant id.', {
    default: 'common',
  }),
  s('auth.providers.apple.client-id', 'string', 'Login with Apple: the Services ID.'),
  s('auth.providers.apple.team-id', 'string', "Login with Apple: the team's id."),
  s('auth.providers.apple.key-id', 'string', "Login with Apple: the key's id."),
  s('auth.providers.apple.private-key', 'string', "Login with Apple: the key's .p8 file, as PEM: ${…}."),
  s('auth.providers.oidc.issuer', 'string', 'Login with any OpenID Connect provider: its issuer.'),
  s('auth.providers.oidc.client-id', 'string', "OpenID Connect provider: the client's id."),
  s('auth.providers.oidc.client-secret', 'string', "OpenID Connect provider: the client's secret: ${…}."),
  s('auth.providers.oidc.name', 'string', "The login button's label.", { default: 'Single sign-on' }),

  s('email.from', 'string', 'The sender, e.g. My App <no-reply@example.com>. Required with an SMTP server.'),
  s('email.smtp.host', 'string', 'The SMTP server. None: emails are written to the log instead.'),
  s('email.smtp.port', 'integer', "The SMTP server's port.", { default: '587', ...PORT }),
  s('email.smtp.username', 'string', 'The SMTP account.'),
  s('email.smtp.password', 'string', "The SMTP account's password: ${…}."),
  s('email.smtp.security', 'string', 'starttls (port 587), tls (port 465) or none (e.g. Mailpit).', {
    values: ['starttls', 'tls', 'none'],
    default: 'starttls',
  }),

  s('storage.type', 'string', 'Where files go: local (disk) or s3.', { values: ['local', 's3'], default: 'local' }),
  s('storage.max-file-size-mb', 'integer', 'The largest file accepted, in MB.', {
    default: '10',
    minimum: 1,
    maximum: 1024,
  }),
  s('storage.allowed-types', 'list', 'The content types accepted, e.g. [image/*, application/pdf]. Empty: any.'),
  s(
    'storage.public-url',
    'string',
    "Where browsers read public files without the backend: the public bucket's URL, or a CDN's. For the frontend.",
  ),
  s('storage.local.path', 'string', 'local: the folder of the files.', { default: 'data/storage' }),
  s('storage.s3.endpoint', 'string', "s3: the service's URL. Empty: AWS S3."),
  s('storage.s3.region', 'string', 's3: the region.', { default: 'auto' }),
  s('storage.s3.bucket', 'string', 's3: the bucket of private files. Required with s3.'),
  s('storage.s3.public-bucket', 'string', 's3: the bucket of public files. Default: <bucket>-public.'),
  s('storage.s3.access-key', 'string', 's3: the access key. Required with s3.'),
  s('storage.s3.secret-key', 'string', 's3: the secret key: ${…}. Required with s3.'),
  s('storage.s3.path-style', 'boolean', 's3: bucket in the path (most S3 services), not in the host name.', {
    default: 'true',
  }),
  s('storage.s3.create-bucket', 'boolean', "s3: create the buckets when they don't exist.", { default: 'false' }),

  s('realtime.retention-hours', 'integer', 'How long events are kept for clients to resume.', {
    default: '24',
    minimum: 1,
    maximum: 24 * 365,
  }),
  s('jobs.concurrency', 'integer', 'Jobs this instance runs at once. 0: none, and no schedules.', {
    default: '2',
    minimum: 0,
    maximum: 100,
  }),
  s('jobs.retention-days', 'integer', 'Done and failed jobs are deleted after this many days.', {
    default: '7',
    minimum: 1,
    maximum: 3650,
  }),

  // This machine's services (Docker Compose), local only: their ports. The backend's own are its settings above
  // (server.port, db.port, email.smtp.port, storage.s3.endpoint).
  ...(
    [
      ['s3-console', "RustFS's console (S3), on this machine."],
      ['mailpit', "Mailpit's page, where this machine's emails are."],
      ['keycloak', 'Keycloak (unobase compose --profile keycloak), on this machine.'],
      ['admin', 'The admin backend and its page (unobase admin), on this machine.'],
    ] as const
  ).map(([name, what]) =>
    s(`services.${name}`, 'integer', `local only: the port of ${what}`, { local: true, minimum: 1, maximum: 65535 }),
  ),
];

/** A key's environment variable: `storage.s3.bucket` → `UB_STORAGE_S3_BUCKET`. */
export const variableName = (key: string): string => `UB_${key.toUpperCase().replace(/[.-]/g, '_')}`;

const BY_VARIABLE = new Map(SETTINGS.map((setting) => [variableName(setting.key), setting]));

/** The setting a variable sets, if any. */
export const settingOf = (variable: string): Setting | undefined => BY_VARIABLE.get(variable);

/** How messages name a setting: its key and its variable, `storage.s3.bucket (UB_STORAGE_S3_BUCKET)`. */
export function label(variable: string): string {
  const setting = BY_VARIABLE.get(variable);
  return setting ? `${setting.key} (${variable})` : variable;
}

/** The catalog's defaults, by variable. */
export const DEFAULTS: Readonly<Record<string, string>> = Object.fromEntries(
  SETTINGS.filter((setting) => setting.default !== undefined).map((setting) => [
    variableName(setting.key),
    setting.default!,
  ]),
);

// ---------------------------------------------------------------------------------------------------------------------
// The file

/** The name `unobase create` writes. */
export const CONFIG_FILE = 'unobase.yaml';
/** The names read: one of them, never both. */
export const CONFIG_FILES = [CONFIG_FILE, 'unobase.yml'] as const;

/** An environment's name: lowercase letters, digits and dashes, a folder name on every system. */
export const ENVIRONMENT_NAME = /^[a-z][a-z0-9-]*$/;
const PROJECT_NAME = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;

export interface ProjectFile {
  /** The file's name: unobase.yaml or unobase.yml. */
  file: string;
  /** The project's name: Docker Compose's, and the base of the local names (database, accounts, bucket). */
  project: string;
  /** The backend `unobase dev` runs: `backend` by default. */
  backend?: string;
  /** `unobase api-types`: where the TypeScript types go, and their names. */
  apiTypes?: { out?: string; name?: string; endpoints?: string };
  /** Each environment's settings as written, by name. */
  environments: Record<string, Record<string, unknown>>;
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A key with nothing after it (`local:` with only comments under it). */
const empty = (value: unknown) => value === undefined || value === null || value === '';

/**
 * The file's text as data. YAML's failsafe schema: every value is a string as written (no guessing: `08` stays `08`),
 * checked against the catalog's types when the settings are read.
 */
export const parseProjectText = (text: string): unknown => parse(text, { schema: 'failsafe' });

/** Reads and checks a project's unobase.yaml; a ConfigError naming the file and the problems. */
export function readProjectFile(path: string): ProjectFile {
  let data: unknown;
  try {
    data = parseProjectText(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ConfigError([`${path}: ${(e as Error).message}`]);
  }
  return checkProjectFile(data, path);
}

/** The parsed file, checked: unknown keys are refused, so a typo can't go unnoticed. */
export function checkProjectFile(data: unknown, path: string): ProjectFile {
  const problems: string[] = [];
  const fail = (message: string) => problems.push(`${path}: ${message}`);
  if (!isMap(data)) throw new ConfigError([`${path}: the file is a map of keys: project, environments…`]);
  const known = ['project', 'backend', 'api-types', 'environments'];
  for (const key of Object.keys(data)) {
    if (key === 'ports') {
      fail('ports: each port is written in environments.local now (server.port, db.port, services…)');
    } else if (!known.includes(key)) {
      fail(`unknown key "${key}" (known: ${known.join(', ')})`);
    }
  }
  const project = data['project'];
  if (typeof project !== 'string' || !PROJECT_NAME.test(project) || project.includes('--')) {
    fail("project must be the project's name: 2 to 32 lowercase letters, digits and single dashes, e.g. project: shop");
  }
  const backend = data['backend'];
  if (backend !== undefined && (typeof backend !== 'string' || backend === '')) {
    fail("backend must be the backend's folder, e.g. backend: api-server");
  }
  const apiTypes = data['api-types'];
  if (apiTypes !== undefined) {
    if (!isMap(apiTypes)) fail('api-types must be a map: out, name, endpoints');
    else {
      for (const [key, value] of Object.entries(apiTypes)) {
        if (!['out', 'name', 'endpoints'].includes(key)) fail(`api-types: unknown key "${key}" (out, name, endpoints)`);
        if (typeof value !== 'string') fail(`api-types.${key} must be a string`);
      }
    }
  }
  const environments: Record<string, Record<string, unknown>> = {};
  const listed = empty(data['environments']) ? {} : data['environments'];
  if (!isMap(listed)) fail('environments must be a map: one key per environment');
  else {
    for (const [name, value] of Object.entries(listed)) {
      if (!ENVIRONMENT_NAME.test(name) || name === 'shared') {
        fail(`environments.${name}: an environment is named like its db/seeds/<name>/ folder (not shared)`);
        continue;
      }
      const block = empty(value) ? {} : value;
      if (!isMap(block)) {
        fail(`environments.${name} must be a map of settings (app-url, db, auth…)`);
        continue;
      }
      for (const problem of flatten(block).problems) fail(`environments.${name}.${problem}`);
      if (name !== 'local' && !empty(block['services'])) {
        fail(`environments.${name}.services: local only (this machine's services)`);
      }
      environments[name] = block;
    }
  }
  if (problems.length > 0) throw new ConfigError(problems);
  return {
    file: basename(path),
    project: project as string,
    ...(backend ? { backend: backend as string } : {}),
    ...(apiTypes ? { apiTypes: { ...(apiTypes as ProjectFile['apiTypes']) } } : {}),
    environments,
  };
}

const KEYS = new Set(SETTINGS.map((setting) => setting.key));
const SECTIONS = new Set(
  SETTINGS.flatMap((setting) =>
    setting.key
      .split('.')
      .slice(0, -1)
      .map((_, i, parts) => parts.slice(0, i + 1).join('.')),
  ),
);

/**
 * An environment's block as variables (by the rule), its values as written; each unknown key, or value of the wrong
 * shape, a problem (relative to the block). Empty keys are skipped: the setting is unset.
 */
function flatten(block: Record<string, unknown>): { variables: Record<string, string>; problems: string[] } {
  const variables: Record<string, string> = {};
  const problems: string[] = [];
  const walk = (value: unknown, path: string) => {
    if (KEYS.has(path)) {
      const setting = SETTINGS.find((s) => s.key === path)!;
      if (empty(value)) return;
      if (Array.isArray(value)) {
        if (setting.type !== 'list') problems.push(`${path}: one value, not a list`);
        else if (value.some((v) => typeof v !== 'string')) problems.push(`${path}: a list of values`);
        else variables[variableName(path)] = value.join(',');
      } else if (typeof value !== 'string') {
        problems.push(`${path}: a value, not a map`);
      } else if (/[\r\n]/.test(value) && setting.key !== 'auth.providers.apple.private-key') {
        problems.push(`${path}: one line only`);
      } else {
        variables[variableName(path)] = value;
      }
      return;
    }
    if (path === '' || SECTIONS.has(path)) {
      if (empty(value)) return;
      if (!isMap(value)) {
        problems.push(`${path}: a section (${sectionKeys(path).join(', ')}), not a value`);
        return;
      }
      for (const [key, child] of Object.entries(value)) walk(child, path === '' ? key : `${path}.${key}`);
      return;
    }
    const parent = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : '';
    problems.push(
      `${path}: unknown setting (${parent === '' ? 'the sections' : parent}: ${sectionKeys(parent).join(', ')})`,
    );
  };
  walk(block, '');
  return { variables, problems };
}

/** The keys right under a section ('' for the top). */
function sectionKeys(section: string): string[] {
  const prefix = section === '' ? '' : `${section}.`;
  const keys = new Set<string>();
  for (const setting of SETTINGS) {
    if (setting.key.startsWith(prefix)) keys.add(setting.key.slice(prefix.length).split('.')[0]!);
  }
  return [...keys];
}

/** `${NAME}` or `${NAME:default}`. */
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::([^}]*))?\}/g;

/** The variables an environment takes its values from (its `${…}`), each with its default if it has one. */
export function placeholders(project: ProjectFile, name: string): { name: string; default?: string }[] {
  const { variables } = flatten(project.environments[name] ?? {});
  const found = new Map<string, string | undefined>();
  for (const value of Object.values(variables)) {
    for (const match of value.matchAll(PLACEHOLDER)) {
      if (!found.has(match[1]!) || match[2] !== undefined) found.set(match[1]!, match[2]);
    }
  }
  return [...found].map(([n, d]) => (d === undefined ? { name: n } : { name: n, default: d }));
}

/**
 * An environment's settings as variables. local: what this machine needs (from the name), then its block, its ports
 * as written. Another: its block only, nothing worked out, so a forgotten setting can't become a local one.
 *
 * @param env where `${…}` take their values; `null`: they are left as written (to check a deployment's settings).
 */
export function environmentVariables(project: ProjectFile, name: string, env: Env | null): Record<string, string> {
  const block = project.environments[name];
  if (!block) {
    const known = Object.keys(project.environments);
    throw new ConfigError([
      `no environment "${name}" in ${project.file}` + (known.length ? ` (${known.join(', ')})` : ' (no environments)'),
    ]);
  }
  const { variables } = flatten(block);
  const problems: string[] = [];
  if (env !== null) {
    for (const [variable, value] of Object.entries(variables)) {
      variables[variable] = value.replace(PLACEHOLDER, (_, ref: string, fallback: string | undefined) => {
        const given = env[ref];
        if (given !== undefined && given !== '') return given;
        if (fallback !== undefined) return fallback;
        problems.push(`${label(variable)}: \${${ref}} is not set (environments.${name} in ${project.file})`);
        return '';
      });
    }
  }
  if (problems.length > 0) throw new ConfigError(problems);
  if (name !== 'local') return variables;
  // Frontends on app-url's origin may call the API with the session cookie (its dev server on its own port).
  const cors: Record<string, string> = variables['UB_APP_URL'] ? { UB_CORS_ORIGINS: variables['UB_APP_URL'] } : {};
  return { ...localDefaults(project), ...cors, ...variables };
}

/**
 * The settings the backend gets from its project's unobase.yaml: the block of its environment (UB_ENV, local by
 * default), `${…}` taken from `env`, and where the SQL is (the db/ folder next to the file). The variables still win
 * over them (loadConfig).
 */
export function fileSettings(path: string, env: Env): Record<string, string> {
  const project = readProjectFile(path);
  const environment = env['UB_ENV'] || 'local';
  return { ...environmentVariables(project, environment, env), UB_DB_LOCATION: join(dirname(path), 'db') };
}

const pascal = (name: string) => name.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());

/**
 * What the project needs on this machine, from its name: the made-up accounts of the services Docker Compose runs,
 * and how to reach them. Their ports are written in environments.local (unobase create chose them). Local values only,
 * never another environment's.
 */
export function localDefaults(project: Pick<ProjectFile, 'project'>): Record<string, string> {
  const id = project.project.replaceAll('-', '_');
  return {
    UB_DB_NAME: id,
    UB_DB_APP_USER: `${id}_app`,
    UB_DB_APP_PASSWORD: `${id}_app_local`,
    UB_DB_MIGRATION_USER: `${id}_owner`,
    UB_DB_MIGRATION_PASSWORD: `${id}_owner_local`,
    UB_AUTH_SECRET: `${id}_local_auth_secret_not_for_production`,
    // Plain HTTP here, dev mode on or off.
    UB_AUTH_COOKIE_SECURE: 'false',
    // Mailpit catches every email.
    UB_EMAIL_FROM: `${pascal(project.project)} <no-reply@${project.project}.localhost>`,
    UB_EMAIL_SMTP_HOST: 'localhost',
    UB_EMAIL_SMTP_SECURITY: 'none',
    // RustFS: used when storage.type is s3.
    UB_STORAGE_S3_REGION: 'us-east-1',
    UB_STORAGE_S3_BUCKET: project.project,
    UB_STORAGE_S3_ACCESS_KEY: `${id}_s3_local`,
    UB_STORAGE_S3_SECRET_KEY: `${id}_s3_local_secret`,
    UB_STORAGE_S3_CREATE_BUCKET: 'true',
  };
}

/**
 * What the backend and the migrations require that a deployment's settings (placeholders left as written) don't
 * have, as keys: the frontend's URL, the database and its accounts, the auth piece's. Empty: nothing missing.
 */
export function missingSettings(variables: Record<string, string>): string[] {
  const has = (key: string) => (variables[variableName(key)] ?? '') !== '';
  const external = variables['UB_AUTH_MODE'] === 'external';
  const required = [
    'app-url',
    'db.host',
    'db.name',
    'db.app-user',
    'db.app-password',
    'db.migration-user',
    'db.migration-password',
    ...(external ? ['auth.external.issuer', 'auth.external.audience', 'auth.external.client-id'] : ['auth.secret']),
    ...(variables['UB_STORAGE_TYPE'] === 's3'
      ? ['storage.s3.bucket', 'storage.s3.access-key', 'storage.s3.secret-key']
      : []),
    ...(has('email.smtp.host') ? ['email.from'] : []),
  ];
  return required.filter((key) => !has(key));
}

// ---------------------------------------------------------------------------------------------------------------------
// The editor's schema, the docs' table

/** Every setting as a Markdown table (docs/configuration.md, "Every setting"): key, variable, default, what. */
export function settingsTable(): string {
  const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const rows = SETTINGS.map((setting) => {
    const values = setting.values ? ` One of: ${setting.values.map((v) => `\`${v}\``).join(', ')}.` : '';
    const range =
      setting.minimum !== undefined && setting.maximum !== undefined
        ? ` From ${setting.minimum} to ${setting.maximum}.`
        : '';
    const list = setting.type === 'list' ? ' A list (comma-separated in the variable).' : '';
    const fallback = setting.default === undefined ? '' : `\`${setting.default === '' ? '""' : setting.default}\``;
    return `| \`${setting.key}\` | \`${variableName(setting.key)}\` | ${fallback} | ${cell(setting.description + values + range + list)} |`;
  });
  return ['| Key | Variable | Default | What |', '|---|---|---|---|', ...rows].join('\n') + '\n';
}

/** The JSON schema of unobase.yaml (config.schema.json): what editors complete and check. */
export function configSchema(): Record<string, unknown> {
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'https://github.com/klagrida/unobase/blob/main/framework/packages/cli/config.schema.json',
    title: 'unobase.yaml',
    description:
      "A Unobase project's configuration (docs/configuration.md): one block per environment. A value may take a variable's: ${NAME} or ${NAME:default}.",
    type: 'object',
    additionalProperties: false,
    required: ['project'],
    properties: {
      project: {
        description:
          "The project's name: Docker Compose's, and the base of the local names (database, accounts, bucket).",
        type: 'string',
        pattern: PROJECT_NAME.source,
      },
      backend: { description: 'The backend unobase dev runs, its folder: backend by default.', type: 'string' },
      'api-types': {
        description: 'unobase api-types: where the TypeScript types go, and their names (docs/openapi.md).',
        type: 'object',
        additionalProperties: false,
        properties: { out: { type: 'string' }, name: { type: 'string' }, endpoints: { type: 'string' } },
      },
      environments: {
        description:
          "Each environment's settings, complete on its own, named like its db/seeds/<name>/ folder. local also gets what this machine needs, from the project's name; its ports are written.",
        type: ['object', 'null'],
        propertyNames: { pattern: ENVIRONMENT_NAME.source, not: { const: 'shared' } },
        properties: { local: blockSchema(true) },
        additionalProperties: blockSchema(false),
      },
    },
  };
}

/** An environment's block in the schema: every setting, the local services' only in local. */
function blockSchema(local: boolean): Record<string, unknown> {
  const block: Record<string, unknown> = { type: ['object', 'null'], additionalProperties: false, properties: {} };
  for (const setting of SETTINGS.filter((s) => local || !s.local)) {
    const parts = setting.key.split('.');
    let node = block;
    for (const part of parts.slice(0, -1)) {
      const properties = node['properties'] as Record<string, Record<string, unknown>>;
      properties[part] ??= { type: ['object', 'null'], additionalProperties: false, properties: {} };
      node = properties[part]!;
    }
    (node['properties'] as Record<string, unknown>)[parts.at(-1)!] = settingSchema(setting);
  }
  return block;
}

function settingSchema(setting: Setting): Record<string, unknown> {
  const placeholder = { type: 'string', pattern: '\\$\\{' };
  const description = `${setting.description}${setting.default !== undefined ? ` Default: ${setting.default}.` : ''} Variable: ${variableName(setting.key)}.`;
  let value: Record<string, unknown>;
  switch (setting.type) {
    case 'boolean':
      value = { anyOf: [{ type: 'boolean' }, { enum: ['true', 'false'] }, placeholder] };
      break;
    case 'integer':
      value = {
        anyOf: [
          { type: 'integer', minimum: setting.minimum, maximum: setting.maximum },
          { type: 'string', pattern: '^[0-9]+$' },
          placeholder,
        ],
      };
      break;
    case 'list':
      value = { type: 'array', items: { type: 'string' } };
      break;
    default:
      value = setting.values
        ? { anyOf: [{ enum: [...setting.values] }, placeholder] }
        : { type: ['string', 'number', 'boolean'] };
  }
  return { description, ...value, ...(setting.default !== undefined ? { default: setting.default } : {}) };
}
