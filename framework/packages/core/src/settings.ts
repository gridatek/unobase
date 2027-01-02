/**
 * The project's configuration (docs/get-started/configuration.md), as Spring Boot's: `unobase.yaml`, in its Unobase folder
 * (`unobase/` by default), the project and the app's settings, every environment's; an environment's own file next to
 * it, `unobase-<name>.yaml` (or its block in unobase.yaml, `environments.<name>`), changes what differs there, key by
 * key (`unobase-local.yaml`: this machine). By topic in lowercase:
 *
 *     project: shop
 *     apps:
 *       web:
 *         type: fullstack
 *         url: https://shop.example.com
 *     db:
 *       host: db.example.com
 *       app-password: ${SHOP_DB_APP_PASSWORD}
 *
 * The settings come from the files only. `${NAME}` and `${NAME:default}` take a value from the environment: secrets,
 * and what the platform gives. Everywhere, in the files, in the code and in messages, a setting is its key
 * (`storage.s3.bucket`); of the environment, only `UB_ENV` and `UB_DEV_MODE` are read.
 *
 * The catalog below lists every setting: the editor schema and the docs come from it. The backend's own file,
 * config.yaml, has the same keys but its app's, at the top ({@link BACKEND_SETTINGS}).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { parse } from 'yaml';

import { APP_NAME, APP_TYPES, catalogKey, EACH_APP, EACH_CUSTOM_EMAIL, EACH_FRONTEND, isServer } from './apps.ts';
import { DOCS } from './docs.ts';
import { ASKED_EMAILS, BUILT_IN_EMAILS, type BuiltInEmail, CUSTOM_EMAIL_NAME, GIVEN } from './email-templates.ts';
import { namesUnder } from './names.ts';
import { oauthProviders } from './login-providers.ts';

export { catalogKey, readApps } from './apps.ts';
export { namesUnder } from './names.ts';
export { DOCS } from './docs.ts';
export { readEmailTemplates } from './email-templates.ts';
export { readTranslations } from './translations.ts';
export { migrationFolders, versionedScript } from './migrations/scripts.ts';

/** The CLI and the runtime read the same booleans. A typo must never turn a setting off. */
export function booleanSetting(value: string): boolean | undefined {
  switch (value.toLowerCase()) {
    case 'true': return true;
    case 'false': return false;
    default: return undefined;
  }
}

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
  /** Its key in unobase.yaml, e.g. `storage.s3.bucket`; `apps.<name>.url` for one that each app has ({@link namedSettings}). */
  key: string;
  /** `list`: a YAML list in the file. */
  type: 'string' | 'boolean' | 'integer' | 'list';
  /** Its allowed values. */
  values?: readonly string[];
  /**
   * When it must be written: always, or when its feature is on (`when` says so in the docs; `test` reads the other
   * settings, by key, as written). Not required: not written means not used (a feature off, no limit).
   */
  required?: true | Condition;
  minimum?: number;
  maximum?: number;
  /** What it does, for the editor and the docs. */
  description: string;
  /** Only in the local environment: a service on this machine, not the backend's. */
  local?: boolean;
  /** One of many alike (a login provider's client id): the docs have one row for all of them. */
  family?: { key: string; description: string };
}

const s = (key: string, type: Setting['type'], description: string, more: Partial<Setting> = {}): Setting => ({
  key,
  type,
  description,
  ...more,
});

const PORT = { minimum: 0, maximum: 65535 };

/** A setting that each app has. */
function isEachApp(setting: Setting): boolean {
  return setting.key.startsWith(`${EACH_APP}.`);
}

/** A setting's value as written, by key ('' when it isn't). */
export type Read = (key: string) => string;

export interface Condition {
  when: string;
  test: (read: Read) => boolean;
}

/** Required when a boolean setting is true. */
const on = (key: string): Condition => ({ when: `${key} is true`, test: (read) => read(key) === 'true' });
/** Required when a setting has this value. */
const is = (key: string, value: string): Condition => ({
  when: `${key} is ${value}`,
  test: (read) => read(key) === value,
});
/** Required when another setting is written. */
const written = (key: string): Condition => ({ when: `${key} is written`, test: (read) => read(key) !== '' });

const ALWAYS = { required: true } as const;
/** Required in the app that is the project's backend. */
const SERVER = { required: { when: 'its type is backend or fullstack', test: (read: Read) => isServer(read(`${EACH_APP}.type`)) } };
/** The sizes a body limit can have, in KB: a backend's `max-body-size-kb`, and a function's or a route's own. */
export const BODY_SIZE_KB = { minimum: 1, maximum: 102_400 };
export const isBodySizeKb = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= BODY_SIZE_KB.minimum && (value as number) <= BODY_SIZE_KB.maximum;

/** How long a backend's `function-timeout-seconds` can be. */
export const FUNCTION_TIMEOUT_SECONDS = { minimum: 1, maximum: 3600 };

/** A limit a minute per address (auth.rate-limit): written when the limits are on. */
const RATE = { minimum: 1, maximum: 100_000, required: on('auth.rate-limit.enabled') };
const DEFAULT_MODE = { required: is('auth.mode', 'default') };
const EXTERNAL_MODE = { required: is('auth.mode', 'external') };
const SMTP = { required: written('email.smtp.host') };
const PUSH = { required: written('push.public-key') };
const S3 = { required: is('storage.type', 's3') };

/** One of Unobase's emails. */
function builtInEmail(name: BuiltInEmail): Setting[] {
  const prefix = `email.built-in.${name}`;
  const fields = [...new Set([...BUILT_IN_EMAILS[name], ...GIVEN])].map((v) => `{{ ${v} }}`).join(', ');
  return [
    s(`${prefix}.subject`, 'string', 'Single-line subject without template variables.'),
    s(`${prefix}.text`, 'string', `Plain text body. Supports ${fields}.`),
    s(`${prefix}.html`, 'string', `Inline HTML. Supports ${fields}.`),
    s(`${prefix}.html-file`, 'string', 'An .html file in the Unobase folder, relative to unobase.yaml.'),
  ];
}

/** The emails that an app uses in place of Unobase's: a name each, of one in `email.custom`. */
const usedEmails = (app: string): Setting[] =>
  ASKED_EMAILS.map((name) => s(`${app}.emails.${name}`, 'string', `The email that this app's users get in place of email.built-in.${name}: its name in email.custom (docs/features/email.md).`));

/** Every setting, in the order of the docs. None has a value in the code: unobase.yaml gives it. */
export const SETTINGS: readonly Setting[] = [
  s(
    'default-locale',
    'string',
    "The whole app's locale when a user has none, e.g. en or fr-CA: of the emails, and in the frontend's config.json (docs/features/translations.md). Required with an emails/translations/ folder.",
  ),
  s(
    'apps.<name>.type',
    'string',
    "What the app is: frontend (pages), backend (the API) or fullstack (one server for both). A project has one backend, or one fullstack app, and as many frontends as it wants: its dashboard, a second site. You choose the names (docs/get-started/configuration.md).",
    { ...ALWAYS, values: APP_TYPES },
  ),
  s(
    'apps.<name>.url',
    'string',
    "Its public address, e.g. https://app.example.com. A frontend's: its pages may call the API with the session cookie, and passkeys work there. The backend's: where login providers send users back; the frontend's own when its host forwards /api.",
    ALWAYS,
  ),
  s(
    'apps.<name>.main',
    'boolean',
    'With several frontends: true in the one where the links in emails go, and the logins that have no other page to go back to.',
  ),
  s(
    'apps.<name>.config-dir',
    'string',
    "Where the CLI writes the app's configuration, from unobase.yaml's folder: a frontend's config.json (unobase frontend-config), e.g. ../frontend/public; the config.yaml that the backend or the fullstack app reads (unobase backend-config), e.g. ../backend, or the build's folder.",
  ),
  s(
    'apps.<name>.auth-client-id',
    'string',
    "External mode: a frontend's own client at the login server, when it isn't the backend's (auth.external.client-id). Its config.json has it, and the backend takes the back-channel logouts of its users.",
  ),
  s(
    'apps.<name>.port',
    'integer',
    "The backend's: the port it listens on, on its machine or in its container (url is its public address).",
    { ...SERVER, ...PORT },
  ),
  s(
    'apps.<name>.max-body-size-kb',
    'integer',
    "The backend's: the largest request body accepted, in KB (1024 is 1 MB), on the framework's routes. Your own routes have your framework's limit; files, storage.max-file-size-mb.",
    { ...SERVER, ...BODY_SIZE_KB },
  ),
  s(
    'apps.<name>.function-timeout-seconds',
    'integer',
    "The backend's: how long a query may run, in seconds: a SQL function called at /api/rpc, or one of db.transaction in your routes. Past it, PostgreSQL stops it, and it changed nothing (504). Longer work is a background job.",
    { ...SERVER, ...FUNCTION_TIMEOUT_SECONDS },
  ),
  s(
    'apps.<name>.client-address-header',
    'string',
    "The backend's, behind a proxy: the header where it puts the browser's address (cf-connecting-ip, x-real-ip…), for the limits per address. Not written: the connection's; behind a proxy, all its visitors then share one limit.",
  ),
  ...usedEmails(EACH_APP).map((setting) => ({
    ...setting,
    family: {
      key: `${EACH_APP}.emails.<email>`,
      description: `With several frontends, the email that this one's users get in place of a built-in one: its name in email.custom (docs/features/email.md). For ${ASKED_EMAILS.join(', ')}.`,
    },
  })),
  s(
    'migrate.runner',
    'string',
    "How unobase migrate runs Flyway, at the database of the environment UB_ENV names: download (its command line, downloaded once for this machine, no Docker) or docker (its image: Linux on arm64, which has no download). unobase migrate needs it.",
    { values: ['docker', 'download'] },
  ),

  s('db.host', 'string', "The database server's host.", ALWAYS),
  s('db.port', 'integer', "The database server's port.", { ...ALWAYS, ...PORT }),
  s('db.name', 'string', 'The database.', ALWAYS),
  s('db.app-user', 'string', 'The account the backend runs as (never the owner).', ALWAYS),
  s('db.app-password', 'string', "The backend's account's password: ${…}.", ALWAYS),
  s('db.migration-user', 'string', "The account migrations run as: the owner of the project's objects. Not in the backend's settings.", ALWAYS),
  s('db.migration-password', 'string', "The migrations' account's password: ${…}.", ALWAYS),
  s(
    'db.ssl',
    'string',
    "TLS to the database: disable (this machine's), require (encrypted), verify-full (and the server's certificate checked, with Node's authorities and NODE_EXTRA_CA_CERTS's).",
    {
      ...ALWAYS,
      values: ['disable', 'require', 'verify-full'],
    },
  ),
  s('db.pool-size', 'integer', "Connections of each of the backend's pools, opened when needed: its own and, with the auth feature, Better Auth's. Up to twice this many in all, and three: how many to plan is in docs/deploy/README.md (Under load).", { ...ALWAYS, minimum: 1, maximum: 1000 }),

  s('auth.mode', 'string', 'default: the app has its accounts. external: a login server has them (auth.external).', {
    ...ALWAYS,
    values: ['default', 'external'],
  }),
  s('auth.secret', 'string', 'Signs the cookies and tokens, at least 32 characters: ${…}.', DEFAULT_MODE),
  s('auth.cookie-secure', 'boolean', 'HTTPS-only session cookie: false on plain HTTP (this machine).', DEFAULT_MODE),
  s(
    'auth.rate-limit.enabled',
    'boolean',
    'Limits per address on logins, signups and the login server, the lock after 10 wrong passwords, and 5 emails of a kind an hour. false: on this machine and in tests only.',
    DEFAULT_MODE,
  ),
  s(
    'auth.rate-limit.login',
    'integer',
    'Login attempts (password, email code, passkey, two-factor code) a minute per address, each way its own count, e.g. 10.',
    RATE,
  ),
  s(
    'auth.rate-limit.signup',
    'integer',
    'Accounts made and emails asked (signup, email code, password reset, verification) a minute per address, e.g. 5.',
    RATE,
  ),
  s('auth.rate-limit.authorize', 'integer', "Apps' logins (/api/auth/oauth2/authorize) a minute per address, e.g. 30.", RATE),
  s('auth.rate-limit.token', 'integer', 'Tokens made and refreshed (/api/auth/oauth2/token) a minute per address, e.g. 20.', RATE),
  s('auth.rate-limit.userinfo', 'integer', 'The user read by apps (/api/auth/oauth2/userinfo) a minute per address, e.g. 60.', RATE),
  s('auth.password-login', 'boolean', 'Email and password login.', DEFAULT_MODE),
  s('auth.require-verified-email', 'boolean', 'No session before the email address is confirmed. Not written: off.'),
  s('auth.email-login.enabled', 'boolean', 'Login with a code sent by email (docs/auth/passwordless.md). Not written: off.'),
  s('auth.email-login.signup', 'boolean', 'An email login for an unknown address creates the account.', {
    required: on('auth.email-login.enabled'),
  }),
  s('auth.passkeys.enabled', 'boolean', 'Passkeys (docs/auth/passwordless.md). Not written: off.'),
  s('auth.passkeys.rp-id', 'string', "The domain passkeys belong to: the host of the frontend's url or a parent domain.", {
    required: on('auth.passkeys.enabled'),
  }),
  s('auth.passkeys.rp-name', 'string', "The app's name devices show.", { required: on('auth.passkeys.enabled') }),
  s('auth.two-factor.enabled', 'boolean', 'Two-factor authentication (docs/auth/two-factor.md). Not written: off.'),
  s('auth.two-factor.issuer', 'string', 'The name authenticator apps show.', {
    required: on('auth.two-factor.enabled'),
  }),
  s('auth.two-factor.required-roles', 'list', 'Users with one of these roles must use two-factor authentication.'),
  s(
    'auth.login-server',
    'boolean',
    "This app is the company's login server too (docs/auth/login-server.md). Not written: off.",
  ),
  s('auth.external.issuer', 'string', "The login server's issuer, where its discovery document is.", EXTERNAL_MODE),
  s('auth.external.audience', 'string', 'The tokens must be made for this API.', EXTERNAL_MODE),
  s('auth.external.client-id', 'string', "The frontend's public client at the login server.", EXTERNAL_MODE),
  s(
    'auth.external.roles-claim',
    'string',
    "external mode: where the token has the user's roles, e.g. realm_access.roles. Not written: the app's own, in ub.users.role.",
  ),
  s(
    'auth.external.scope',
    'string',
    'What the frontend asks the login server for, e.g. openid email profile.',
    EXTERNAL_MODE,
  ),
  ...oauthProviders().flatMap(([id, { name, settings = [] }]) => [
    s(`auth.providers.${id}.client-id`, 'string', `Login with ${name}: the OAuth client's id.`, {
      family: {
        key: 'auth.providers.<provider>.client-id',
        description: "Login with a provider (docs/auth/social-login.md lists them, e.g. google): the OAuth client's id.",
      },
    }),
    s(`auth.providers.${id}.client-secret`, 'string', `Login with ${name}: the OAuth client's secret: \${…}.`, {
      family: {
        key: 'auth.providers.<provider>.client-secret',
        description: "Login with a provider: the OAuth client's secret: ${…}.",
      },
    }),
    ...settings.map(({ key, description, values, optional }) =>
      s(`auth.providers.${id}.${key}`, 'string', `Login with ${name}: ${description}`, {
        ...(values && { values }),
        ...(!optional && { required: written(`auth.providers.${id}.client-id`) }),
      }),
    ),
  ]),
  s('auth.providers.apple.client-id', 'string', 'Login with Apple: the Services ID.'),
  s('auth.providers.apple.team-id', 'string', "Login with Apple: the team's id."),
  s('auth.providers.apple.key-id', 'string', "Login with Apple: the key's id."),
  s('auth.providers.apple.private-key', 'string', "Login with Apple: the key's .p8 file, as PEM: ${…}."),
  s(
    'auth.providers.apple.bundle-id',
    'string',
    "Login with Apple: the iPhone app's bundle id, for Apple's own dialog in it. Not written: no app.",
  ),
  s('auth.providers.oidc.issuer', 'string', 'Login with any OpenID Connect provider: its issuer.'),
  s('auth.providers.oidc.client-id', 'string', "OpenID Connect provider: the client's id."),
  s('auth.providers.oidc.client-secret', 'string', "OpenID Connect provider: the client's secret: ${…}."),
  s('auth.providers.oidc.name', 'string', "OpenID Connect provider: the login button's label.", {
    required: written('auth.providers.oidc.issuer'),
  }),

  s('email.from', 'string', 'The sender, e.g. My App <no-reply@example.com>.', SMTP),
  s('email.smtp.host', 'string', 'The SMTP server. Not written: no email is sent; on this machine, they are written to the log.'),
  s('email.smtp.port', 'integer', "The SMTP server's port.", { ...SMTP, ...PORT }),
  s('email.smtp.username', 'string', 'The SMTP account. Not written: no login.'),
  s('email.smtp.password', 'string', "The SMTP account's password: ${…}."),
  s('email.smtp.security', 'string', 'starttls (port 587), tls (port 465) or none (e.g. Mailpit).', {
    ...SMTP,
    values: ['starttls', 'tls', 'none'],
  }),

  ...(Object.keys(BUILT_IN_EMAILS) as BuiltInEmail[]).flatMap(builtInEmail),
  s(`${EACH_CUSTOM_EMAIL}.overrides`, 'string', 'Your own email, under a name of yours (docs/features/email.md): the built-in one that it replaces, for the apps that use it (apps.<name>.emails). Not written: a new email, which your code sends.', { values: ASKED_EMAILS }),
  s(`${EACH_CUSTOM_EMAIL}.app`, 'string', "Your new email, sent with ub.sendTemplate or ub.send_template: the app it opens, one of the frontends, whose address is {{ appUrl }}. Not written: the main one."),
  s(`${EACH_CUSTOM_EMAIL}.subject`, 'string', "Your own email's subject, on one line. It and the text are required. All three support the values it is sent with, {{ to }}, {{ appUrl }} and {{ t.… }}."),
  s(`${EACH_CUSTOM_EMAIL}.text`, 'string', "Your own email's plain text."),
  s(`${EACH_CUSTOM_EMAIL}.html`, 'string', "Your own email's HTML, written here."),
  s(`${EACH_CUSTOM_EMAIL}.html-file`, 'string', "Your own email's HTML: an .html file in the Unobase folder, relative to unobase.yaml."),

  s('storage.type', 'string', 'Where files go: local (disk) or s3.', { ...ALWAYS, values: ['local', 's3'] }),
  s('storage.max-file-size-mb', 'integer', 'The largest file accepted, in MB.', {
    ...ALWAYS,
    minimum: 1,
    maximum: 1024,
  }),
  s('storage.allowed-types', 'list', 'The content types accepted, e.g. [image/*, application/pdf]. Not written: any.'),
  s(
    'storage.public-url',
    'string',
    "Public bucket or CDN base URL for file links in the API and frontend. Defaults to the backend's public file route.",
  ),
  s('storage.local.path', 'string', "The folder of the files, which the backend can write in. Relative: from unobase.yaml's folder (unobase backend-config writes it so).", {
    required: is('storage.type', 'local'),
  }),
  s('storage.s3.endpoint', 'string', "s3: the service's URL. Not written: AWS S3."),
  s('storage.s3.region', 'string', 'The region, e.g. auto, us-east-1.', S3),
  s('storage.s3.bucket', 'string', 'The bucket of private files.', S3),
  s('storage.s3.public-bucket', 'string', 'The bucket of public files: another one, which anyone can read.', S3),
  s('storage.s3.access-key', 'string', 'The access key.', S3),
  s('storage.s3.secret-key', 'string', 'The secret key: ${…}.', S3),
  s('storage.s3.path-style', 'boolean', 'Bucket in the path (most S3 services), not in the host name.', S3),
  s('storage.s3.create-bucket', 'boolean', "s3: create the buckets when they don't exist, and let anyone read the public one. Not written: off."),

  s('realtime.retention-hours', 'integer', 'How long saved messages are kept, for apps that come back after a disconnect.', {
    ...ALWAYS,
    minimum: 1,
    maximum: 24 * 365,
  }),
  s('jobs.concurrency', 'integer', 'Jobs this instance runs at once. 0: none, and no schedules.', {
    ...ALWAYS,
    minimum: 0,
    maximum: 100,
  }),
  s('jobs.timeout-seconds', 'integer', 'How long a job may take, in seconds. Past it, the attempt fails and is tried again, and its place is free.', {
    ...ALWAYS,
    minimum: 1,
    maximum: 86_400,
  }),
  s('jobs.retention-days', 'integer', 'Done and failed jobs are deleted after this many days.', {
    ...ALWAYS,
    minimum: 1,
    maximum: 3650,
  }),

  s('push.public-key', 'string', 'Push notifications (docs/features/push.md): the public key, from npx web-push generate-vapid-keys. Not written: off.'),
  s('push.private-key', 'string', 'Its private key: ${…}.', PUSH),
  s('push.contact', 'string', 'Where the push services can reach you about them, e.g. mailto:admin@example.com.', PUSH),

  // This machine's services (Docker Compose), local only: their ports. The backend's own are its settings above
  // (its app's port, db.port, storage.s3.endpoint).
  ...(
    [
      ['s3-console', "RustFS's console (S3), on this machine."],
      ['mailpit', "Mailpit's page, where this machine's emails are."],
      ['mailpit-smtp', "Mailpit's SMTP server, where the backend sends this machine's emails (the local email.smtp.port)."],
      ['keycloak', 'Keycloak (unobase compose --profile keycloak), on this machine.'],
    ] as const
  ).map(([name, what]) =>
    s(`services.${name}`, 'integer', `local only: the port of ${what}`, { local: true, minimum: 1, maximum: 65535 }),
  ),
];

/**
 * Keys the code gives, never unobase.yaml: the project's db/ folder (for the startup check), and its translations by
 * locale, as JSON read from translations/.
 */
export const CODE_KEYS: readonly string[] = ['db.location', 'translations'];

/** Of an app's settings, those that its backend reads. */
const BACKEND_KEYS = ['url', 'port', 'max-body-size-kb', 'function-timeout-seconds', 'client-address-header'];

/**
 * The backend's settings, its config.yaml's (docs/get-started/backend.md): the file of one app, so its own are at the top,
 * without `apps` nor its name; of the other apps, what it needs. The rest is unobase.yaml's.
 */
export const BACKEND_SETTINGS: readonly Setting[] = [
  ...BACKEND_KEYS.map((key): Setting => {
    const { required, ...setting } = SETTINGS.find((each) => each.key === `${EACH_APP}.${key}`)!;
    return { ...setting, key, ...(required && { required: true }) };
  }),
  s('main-frontend', 'string', 'The name of the main one, where the links in emails go and the logins that have no other page to go back to: the app with main: true.'),
  s(`${EACH_FRONTEND}.url`, 'string', "A frontend's address, by the app's name: its pages may call it. None written: its own, one server for the pages and the API.", ALWAYS),
  ...usedEmails(EACH_FRONTEND),
  ...SETTINGS.filter((setting) => !isEachApp(setting)).flatMap((setting) =>
    setting.key === 'auth.external.client-id'
      ? [setting, s('auth.external.other-client-ids', 'list', "The frontends' own clients at the login server: a back-channel logout of theirs counts too.")]
      : [setting],
  ),
];

/** One of an email's template, or the email that an app uses: in unobase.yaml or in the backend's file. */
export const isTemplateKey = (key: string): boolean => /^email\.(built-in|custom)\.|^(apps|frontends)\.[^.]+\.emails\./.test(key);

/**
 * A problem of the backend, with what to change: the key in unobase.yaml of a setting that is its app's there. For a text,
 * the command too: the backend reads a copy of emails/translations/, which can be older than the builder's file.
 */
export function withProjectKey(problem: string): string {
  if (/\btranslations\/\S+\.json\b/.test(problem)) {
    return `${problem}. This is the backend's copy: after a change, run npx unobase build in the Unobase folder`;
  }
  const frontend = /^frontends(\.\S+?)(?=:? )/.exec(problem);
  if (frontend) return `${problem} (apps${frontend[1]} in ${CONFIG_FILE})`;
  if (problem.startsWith('main-frontend ')) return `${problem} (main: true in its app, in ${CONFIG_FILE})`;
  const key = /^[a-z-]+(?= )/.exec(problem)?.[0] ?? '';
  return BACKEND_KEYS.includes(key) ? `${problem} (${EACH_APP}.${key} in ${CONFIG_FILE})` : problem;
}

/**
 * Settings given in the code (`createUnobase`'s `settings`): by key, as config.yaml has them, with `UB_ENV` and
 * `UB_DEV_MODE`. A problem for each key that isn't a setting.
 */
export function codeSettingsProblems(settings: Record<string, unknown>): string[] {
  return Object.keys(settings).flatMap((key) => {
    // UB_ENV and UB_DEV_MODE: the framework's two variables, which code may give too (tests).
    if (BACKEND.find(key) || CODE_KEYS.includes(key) || (RUNTIME_VARIABLES as readonly string[]).includes(key)) return [];
    return [`settings: ${key}: unknown setting`];
  });
}

/**
 * The catalog for these settings: one under a name of the builder's (an app's `apps.<name>.url`, their own email's
 * `email.custom.<name>.text`) once for each name they have, by its key.
 *
 * @param catalog the backend's file has its own ({@link BACKEND_SETTINGS})
 */
export function namedSettings(variables: Env, catalog: readonly Setting[] = SETTINGS): Setting[] {
  const done = new Set<string>();
  return catalog.flatMap((setting): Setting[] => {
    const [section, rest] = setting.key.split('.<name>.') as [string, string?];
    if (rest === undefined) return [setting];
    if (done.has(section)) return [];
    done.add(section);
    const each = catalog.filter(({ key }) => key.startsWith(`${section}.<name>.`));
    return namesUnder(variables, section).flatMap((name) => {
      const own = (key: string) => key.replace(`${section}.<name>`, `${section}.${name}`);
      return each.map((one): Setting => {
        const { required } = one;
        return {
          ...one,
          key: own(one.key),
          ...(typeof required === 'object' && { required: { ...required, test: (read: Read) => required.test((key) => read(own(key))) } }),
        };
      });
    });
  });
}

/** The settings an environment requires (by its settings as written, by variable) that it doesn't have, as keys. */
export function missingSettings(variables: Record<string, string>): string[] {
  const read: Read = (key) => variables[key] ?? '';
  return namedSettings(variables).filter(
    (setting) =>
      !setting.local &&
      (setting.required === true || (setting.required !== undefined && setting.required.test(read))) &&
      read(setting.key) === '',
  ).map((setting) => setting.key);
}

/** When a setting is required, in words: "Required.", "Required when storage.type is s3.", or nothing. */
export function requiredWords(setting: Setting): string {
  if (setting.required === undefined) return '';
  return setting.required === true ? 'Required.' : `Required when ${setting.required.when}.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The file

/** The name `unobase init` writes. */
export const CONFIG_FILE = 'unobase.yaml';
/** The names read: one of them, never both. */
export const CONFIG_FILES = [CONFIG_FILE, 'unobase.yml'] as const;

/**
 * An environment's own file, next to unobase.yaml: `unobase-<name>.yaml` (or `.yml`), as Spring Boot's
 * `application-<profile>.yaml`: what differs from unobase.yaml's settings in that environment, on top of them. Its
 * settings at the top, the same keys as an `environments.<name>` block.
 */
export const ENVIRONMENT_FILE = /^unobase-(.*)\.ya?ml$/;

/** The name of an environment's own file. */
export const environmentFile = (name: string): string => `unobase-${name}.yaml`;

/** An environment's name: lowercase letters, digits and dashes, a folder name on every system. */
export const ENVIRONMENT_NAME = /^[a-z][a-z0-9-]*$/;
const PROJECT_NAME = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;

export interface ProjectFile {
  /** The file's name: unobase.yaml or unobase.yml. */
  file: string;
  /** The project's name: Docker Compose's, and the base of the local names (database, accounts, bucket). */
  project: string;
  /**
   * `unobase types` (docs/database/types.md): the files the project's types go to (the same in each: a standalone
   * frontend's and backend's, or one a monorepo shares).
   */
  types?: { out?: string[] };
  /**
   * `unobase pull` (docs/deploy/copy-production.md): by table (`public.customers`) and column, the SQL that takes its
   * place in the copy, and the tables left empty.
   */
  pull?: { replace: Record<string, Record<string, string>>; empty: string[] };
  /** The app's settings, at the top of unobase.yaml: every environment's, under what its own file changes. */
  settings: Record<string, unknown>;
  /** What each environment changes, as written, by name: its own file, or its `environments.<name>` block. */
  environments: Record<string, Record<string, unknown>>;
  /** Where each environment's changes are written, by name: unobase.yaml (`environments.<name>`) or its own file. */
  sources: Record<string, string>;
}

/**
 * Where an environment's settings are written, for messages: `unobase.yaml + unobase-local.yaml`, `unobase.yaml`, or
 * `unobase.yaml + environments.local in unobase.yaml`.
 *
 * @param path how a file is named (its folder added, for one)
 */
export function environmentPlace(project: ProjectFile, name: string, path = (file: string) => file): string {
  const places: string[] = [];
  if (Object.keys(project.settings).length > 0) places.push(path(project.file));
  const source = project.sources[name];
  if (source !== undefined) {
    places.push(source === project.file ? `environments.${name} in ${path(source)}` : path(source));
  }
  return places.length > 0 ? places.join(' + ') : `${path(project.file)} or ${path(environmentFile(name))}`;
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

/**
 * Reads and checks a project's unobase.yaml, and the environments' own files next to it (unobase-<name>.yaml); a
 * ConfigError naming the files and the problems.
 */
export function readProjectFile(path: string): ProjectFile {
  const read = (file: string): unknown => {
    try {
      return parseProjectText(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new ConfigError([`${file}: ${(e as Error).message}`]);
    }
  };
  const data = read(path);
  const files = readdirSync(dirname(path))
    .filter((name) => ENVIRONMENT_FILE.test(name))
    .sort()
    .map((file) => ({ file, data: read(join(dirname(path), file)) }));
  return checkProjectFile(data, path, files);
}

/**
 * The parsed files, checked: unknown keys are refused, so a typo can't go unnoticed.
 *
 * @param files the environments' own files, by name (unobase-<name>.yaml), parsed
 */
export function checkProjectFile(
  data: unknown,
  path: string,
  files: readonly { file: string; data: unknown }[] = [],
): ProjectFile {
  const problems: string[] = [];
  const fail = (message: string) => problems.push(`${path}: ${message}`);
  if (!isMap(data)) throw new ConfigError([`${path}: the file is a map of keys: project, then the app's settings…`]);
  // The project's keys; the rest are the app's settings, every environment's.
  const known = ['project', 'types', 'pull', 'environments'];
  const settings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!known.includes(key)) settings[key] = value;
  }
  for (const problem of flatten(settings).problems) fail(problem);
  if (!empty(settings['services'])) fail("services: local only (this machine's services): in unobase-local.yaml");
  const project = data['project'];
  if (typeof project !== 'string' || !PROJECT_NAME.test(project) || project.includes('--')) {
    fail("project must be the project's name: 2 to 32 lowercase letters, digits and single dashes, e.g. project: shop");
  }
  const types = data['types'];
  let typesFile: ProjectFile['types'];
  if (types !== undefined) {
    if (!isMap(types)) fail('types must be a map: out');
    else {
      typesFile = {};
      for (const [key, value] of Object.entries(types)) {
        if (key !== 'out') {
          fail(`types: unknown key "${key}" (out)`);
          continue;
        }
        const files = typeof value === 'string' ? [value] : value;
        if (!Array.isArray(files) || files.length === 0 || !files.every((file) => typeof file === 'string')) {
          fail('types.out must be a file or a list of files, from unobase.yaml\'s folder');
        } else typesFile.out = files as string[];
      }
    }
  }
  const pull = data['pull'];
  let pullFile: ProjectFile['pull'];
  if (pull !== undefined) {
    if (!isMap(pull)) fail('pull must be a map: replace, empty');
    else {
      pullFile = { replace: {}, empty: [] };
      for (const key of Object.keys(pull)) {
        if (key !== 'replace' && key !== 'empty') fail(`pull: unknown key "${key}" (replace, empty)`);
      }
      const replace = empty(pull['replace']) ? {} : pull['replace'];
      if (!isMap(replace)) fail('pull.replace must be a map of tables: public.customers…');
      else {
        for (const [table, columns] of Object.entries(replace)) {
          if (!isMap(columns) || !Object.values(columns).every((value) => typeof value === 'string' && value !== '')) {
            fail(`pull.replace.${table} must be a map of columns, each with the SQL that takes its place (null for none)`);
          } else pullFile.replace[table] = columns as Record<string, string>;
        }
      }
      const tables = empty(pull['empty']) ? [] : pull['empty'];
      if (!Array.isArray(tables) || !tables.every((table) => typeof table === 'string')) {
        fail('pull.empty must be a list of tables: public.page_views…');
      } else pullFile.empty = tables as string[];
    }
  }
  const environments: Record<string, Record<string, unknown>> = {};
  const sources: Record<string, string> = {};
  const file = basename(path);
  // One environment's settings, written in `source`; `say` names a problem in it, of one of its keys if `keyed`.
  const add = (name: string, value: unknown, source: string, say: (problem: string, keyed?: boolean) => void) => {
    if (sources[name] !== undefined) {
      say(`the ${name} environment is in ${sources[name]} too: write it in one place`);
      return;
    }
    const block = empty(value) ? {} : value;
    if (!isMap(block)) {
      say('must be a map of settings (apps, db, auth…)');
      return;
    }
    const { variables, cleared, problems } = flatten(block);
    for (const problem of problems) say(problem, true);
    // The build writes the emails once, for every environment.
    for (const key of [...Object.keys(variables), ...cleared].filter(isTemplateKey)) {
      say(`${key}: the same in every environment: in ${CONFIG_FILE}, with a variable (\${NAME:default}) for a value that differs`, true);
    }
    if (name !== 'local' && !empty(block['services'])) say("services: local only (this machine's services)", true);
    environments[name] = block;
    sources[name] = source;
  };
  const listed = empty(data['environments']) ? {} : data['environments'];
  if (!isMap(listed)) fail('environments must be a map: one key per environment');
  else {
    for (const [name, value] of Object.entries(listed)) {
      if (!ENVIRONMENT_NAME.test(name) || name === 'shared') {
        fail(`environments.${name}: an environment is named like its db/seeds/<name>/ folder (not shared)`);
        continue;
      }
      add(name, value, file, (problem, keyed) => fail(`environments.${name}${keyed ? '.' : ': '}${problem}`));
    }
  }
  for (const { file: own, data: value } of files) {
    const say = (problem: string) => problems.push(`${join(dirname(path), own)}: ${problem}`);
    const name = own.match(ENVIRONMENT_FILE)![1]!;
    if (!ENVIRONMENT_NAME.test(name) || name === 'shared') {
      say("an environment's file is unobase-<name>.yaml, named like its db/seeds/<name>/ folder (not shared)");
      continue;
    }
    add(name, value, own, say);
  }
  if (problems.length > 0) throw new ConfigError(problems);
  return {
    file: basename(path),
    project: project as string,
    ...(typesFile ? { types: typesFile } : {}),
    ...(pullFile ? { pull: pullFile } : {}),
    settings,
    environments,
    sources,
  };
}

/** The settings a file may have, by path. */
interface Catalog {
  find(path: string): Setting | undefined;
  isSection(path: string): boolean;
  /** The keys right under a section ('' for the top). */
  under(section: string): string[];
  /** What the top's keys are, in a message. */
  top: string;
}

function catalogOf(settings: readonly Setting[], top: string): Catalog {
  const byKey = new Map(settings.map((setting) => [setting.key, setting]));
  const sections = new Set(settings.flatMap(({ key }) => key.split('.').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('.'))));
  return {
    find: (path) => byKey.get(catalogKey(path)),
    isSection: (path) => sections.has(catalogKey(path)),
    under: (section) => {
      const prefix = section === '' ? '' : `${catalogKey(section)}.`;
      return [...new Set(settings.filter(({ key }) => key.startsWith(prefix)).map(({ key }) => key.slice(prefix.length).split('.')[0]!))];
    },
    top,
  };
}

/** unobase.yaml's. */
const PROJECT = catalogOf(SETTINGS, 'the sections');
const BACKEND = catalogOf(BACKEND_SETTINGS, 'the settings');

/**
 * An environment's block as variables (by the rule), its values as written; each unknown key, or value of the wrong
 * shape, a problem (relative to the block). A key written empty is `cleared`: unset, even if unobase.yaml sets it.
 */
function flatten(block: Record<string, unknown>, catalog = PROJECT): {
  variables: Record<string, string>;
  cleared: string[];
  problems: string[];
} {
  const variables: Record<string, string> = {};
  const cleared: string[] = [];
  const problems: string[] = [];
  const walk = (value: unknown, path: string) => {
    const setting = catalog.find(path);
    if (setting) {
      if (empty(value)) {
        cleared.push(path);
        return;
      }
      if (Array.isArray(value)) {
        if (setting.type !== 'list') problems.push(`${path}: one value, not a list`);
        else if (value.some((v) => typeof v !== 'string')) problems.push(`${path}: a list of values`);
        else variables[path] = value.join(',');
      } else if (typeof value !== 'string') {
        problems.push(`${path}: a value, not a map`);
      } else if (
        /[\r\n]/.test(value) &&
        setting.key !== 'auth.providers.apple.private-key' &&
        !(isTemplateKey(path) && /\.(text|html)$/.test(path))
      ) {
        problems.push(`${path}: one line only`);
      } else {
        variables[path] = value;
      }
      return;
    }
    if (path === '' || catalog.isSection(path)) {
      if (empty(value)) return;
      if (!isMap(value)) {
        problems.push(`${path}: a section (${catalog.under(path).join(', ')}), not a value`);
        return;
      }
      for (const [key, child] of Object.entries(value)) walk(child, path === '' ? key : `${path}.${key}`);
      return;
    }
    const parent = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : '';
    const named = { apps: "an app's name", 'email.custom': "an email's name" }[parent];
    if (named && catalog.isSection(`${parent}.<name>`)) {
      problems.push(`${path}: ${named} has lowercase letters, digits and dashes`);
      return;
    }
    problems.push(
      `${path}: unknown setting (${parent === '' ? catalog.top : parent}: ${catalog.under(parent).join(', ')})`,
    );
  };
  walk(block, '');
  return { variables, cleared, problems };
}

/** `${NAME}` or `${NAME:default}`. */
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::([^}]*))?\}/g;

/** `value` with each `${…}` taken from `env`, else its default; the names neither gives are listed (left empty). */
export function resolvePlaceholders(value: string, env: Env): { value: string; missing: string[] } {
  const missing: string[] = [];
  const resolved = value.replace(PLACEHOLDER, (_, ref: string, fallback: string | undefined) => {
    const given = env[ref];
    if (given !== undefined && given !== '') return given;
    if (fallback !== undefined) return fallback;
    missing.push(ref);
    return '';
  });
  return { value: resolved, missing };
}

/**
 * An environment's settings as written, as variables: unobase.yaml's, then its own file's (or block's) on top, key by
 * key, as Spring Boot's profiles; a key it writes empty is unset. Null: neither has any.
 */
function asWritten(project: ProjectFile, name: string): Record<string, string> | null {
  const own = project.environments[name];
  if (own === undefined && Object.keys(project.settings).length === 0) return null;
  const variables = flatten(project.settings).variables;
  if (own !== undefined) {
    const changes = flatten(own);
    for (const variable of changes.cleared) delete variables[variable];
    Object.assign(variables, changes.variables);
  }
  return variables;
}

/** The variables an environment takes its values from (its `${…}`), each with its default if it has one. */
export function placeholders(project: ProjectFile, name: string): { name: string; default?: string }[] {
  const variables = asWritten(project, name) ?? {};
  const found = new Map<string, string | undefined>();
  for (const value of Object.values(variables)) {
    for (const match of value.matchAll(PLACEHOLDER)) {
      if (!found.has(match[1]!) || match[2] !== undefined) found.set(match[1]!, match[2]);
    }
  }
  return [...found].map(([n, d]) => (d === undefined ? { name: n } : { name: n, default: d }));
}

/**
 * An environment's settings, by key: unobase.yaml's, then what its own file (or block) changes. Nothing is added:
 * what isn't written isn't set.
 *
 * @param env where `${…}` take their values; `null`: they are left as written (to check a deployment's settings). An
 *   email's are always: only the backend fills them in, when it starts.
 */
export function environmentSettings(project: ProjectFile, name: string, env: Env | null): Record<string, string> {
  const variables = asWritten(project, name);
  if (variables === null) {
    throw new ConfigError([
      `no settings for "${name}": none in ${project.file}, no ${environmentFile(name)} next to it, no environments.${name}`,
    ]);
  }
  const problems: string[] = [];
  if (env !== null) {
    for (const [variable, value] of Object.entries(variables)) {
      if (isTemplateKey(variable)) continue;
      const resolved = resolvePlaceholders(value, env);
      variables[variable] = resolved.value;
      for (const ref of resolved.missing) {
        problems.push(`${variable}: \${${ref}} is not set (${environmentPlace(project, name)})`);
      }
    }
  }
  if (problems.length > 0) throw new ConfigError(problems);
  return variables;
}

/** The backend's own file, written by unobase backend-config: one environment's settings, without unobase.yaml's keys. */
const BACKEND_CONFIG_FILE = /^config\.ya?ml$/;
const PROJECT_FILE = /^unobase\.ya?ml$/;

/** Resolve settings and email templates together. Locale files are relative to config.yaml. */
function configFileSettings(path: string, env: Env): Record<string, string> {
  let data: unknown;
  try {
    data = parseProjectText(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ConfigError([`${path}: ${(e as Error).message}`]);
  }
  if (!isMap(data)) throw new ConfigError([`${path}: must be a map of settings (url, port, db, auth…)`]);
  const { 'translations-dir': translations, ...settings } = data;
  const { variables, problems } = flatten(settings, BACKEND);
  if (problems.length > 0) throw new ConfigError(problems.map((problem) => `${path}: ${problem}`));
  const missing: string[] = [];
  for (const [variable, value] of Object.entries(variables)) {
    const resolved = resolvePlaceholders(value, env);
    variables[variable] = resolved.value;
    for (const ref of resolved.missing) missing.push(`${variable}: \${${ref}} is not set (${path})`);
  }
  if (missing.length > 0) throw new ConfigError(missing);
  const storage = variables['storage.local.path'];
  if (storage) variables['storage.local.path'] = resolve(dirname(path), storage);
  if (translations !== undefined) {
    if (typeof translations !== 'string' || !translations) throw new ConfigError([`${path}: translations-dir must be a path`]);
    const folder = resolve(dirname(path), translations);
    if (!existsSync(folder)) throw new ConfigError([`${folder} is missing. Run npx unobase build in the Unobase folder.`]);
    const locales = readTranslationFiles(folder);
    if (Object.keys(locales).length) variables['translations'] = JSON.stringify(locales);
  }
  return variables;
}

/** Only top-level locale files belong to Unobase. Other files are available to the app. */
export function readTranslationFiles(folder: string): Record<string, unknown> {
  try {
    const files = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name).sort();
    return Object.fromEntries(files.map((file) => {
      const text = readFileSync(join(folder, file), 'utf8');
      try {
        return [file.slice(0, -'.json'.length), JSON.parse(text)];
      } catch (error) {
        throw new ConfigError([`emails/translations/${file}: not valid JSON (${(error as Error).message})`]);
      }
    }));
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError([(error as Error).message]);
  }
}

/** The only variables the framework reads from the environment, besides the files' `${…}`. */
export const RUNTIME_VARIABLES = ['UB_ENV', 'UB_DEV_MODE'] as const;

/** Of `env`, what the backend reads itself: which environment, and dev mode. Every setting is the files'. */
export function runtimeVariables(env: Env): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const name of RUNTIME_VARIABLES) {
    const value = env[name];
    if (value) variables[name] = value;
  }
  return variables;
}

/**
 * The settings of the backend's file, its config.yaml (or config.yml), written by unobase backend-config: one
 * environment's, its `${…}` from `env`, with email templates and the translation files from unobase build.
 */
export function fileSettings(path: string, env: Env): Record<string, string> {
  const name = basename(path);
  if (BACKEND_CONFIG_FILE.test(name)) return configFileSettings(path, env);
  const what = PROJECT_FILE.test(name) ? 'never unobase.yaml' : `not ${name}`;
  throw new ConfigError([
    `${path}: the backend reads its own config.yaml, ${what}: run npx unobase backend-config in the Unobase folder (--env <name> for a deployment), then point config: at the config.yaml it writes`,
  ]);
}

// ---------------------------------------------------------------------------------------------------------------------
// The editor's schema, the docs' table

/** Every setting as a Markdown table (docs/get-started/configuration.md, "Every setting"): key, when required, what. */
export function settingsTable(): string {
  const cell = (text: string) =>
    text.replaceAll('|', '\\|').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replace(DOCS_PAGE, '[$2](../$1/$2)');
  const families = new Set<string>();
  const listed = SETTINGS.flatMap((setting) => {
    if (!setting.family) return [setting];
    if (families.has(setting.family.key)) return [];
    families.add(setting.family.key);
    return [{ ...setting, ...setting.family }];
  });
  const rows = listed.map((setting) => {
    const values = setting.values ? ` One of: ${setting.values.map((v) => `\`${v}\``).join(', ')}.` : '';
    const range =
      setting.minimum !== undefined && setting.maximum !== undefined
        ? ` From ${setting.minimum} to ${setting.maximum}.`
        : '';
    const list = setting.type === 'list' ? ' A list.' : '';
    const required =
      setting.required === undefined ? '' : setting.required === true ? 'Yes' : `When ${setting.required.when}`;
    return `| \`${setting.key}\` | ${cell(required)} | ${cell(setting.description + values + range + list)} |`;
  });
  return ['| Key | Required | What |', '|---|---|---|', ...rows].join('\n') + '\n';
}

/** A page of the documentation, as the descriptions name it. */
const DOCS_PAGE = /\bdocs\/([a-z-]+)\/([A-Za-z-]+\.md)/g;

/** A schema whose descriptions link to the documentation's pages: editors show them to builders. */
const withLinks = (schema: Record<string, unknown>): Record<string, unknown> =>
  JSON.parse(JSON.stringify(schema).replace(DOCS_PAGE, `${DOCS}/$1/$2`));

/** The JSON schema of unobase.yaml (config.schema.json): what editors complete and check. */
export function configSchema(): Record<string, unknown> {
  return withLinks({
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'https://github.com/gridatek/unobase/blob/main/framework/packages/cli/config.schema.json',
    title: 'unobase.yaml',
    description:
      "A Unobase project's configuration (docs/get-started/configuration.md): the project, then the app's settings, every environment's. An environment's own file next to it, unobase-<name>.yaml, changes what differs (unobase-local.yaml: this machine). A value may take a variable's: ${NAME} or ${NAME:default}.",
    type: 'object',
    additionalProperties: false,
    required: ['project'],
    properties: {
      // The app's settings: every setting but this machine's services.
      ...(blockSchema(false, true)['properties'] as Record<string, unknown>),
      project: {
        description:
          "The project's name: Docker Compose's, and the base of the local names (database, accounts, bucket).",
        type: 'string',
        pattern: PROJECT_NAME.source,
      },
      types: {
        description:
          "unobase types: the project's TypeScript types, the same for its frontend and its backend (docs/database/types.md).",
        type: 'object',
        additionalProperties: false,
        properties: {
          out: {
            description:
              "The file the types go to, or a list of files that each get them (a standalone frontend's and backend's), from unobase.yaml's folder.",
            oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }],
          },
        },
      },
      pull: {
        description:
          "unobase pull: what takes the personal data's place when an environment's database is copied to this machine (docs/deploy/copy-production.md).",
        type: 'object',
        additionalProperties: false,
        properties: {
          replace: {
            description:
              "By table (public.customers), then by column: the SQL that takes its place, run on the environment's server. A text is in single quotes ('Customer'), null for none, the column's own name to copy it as it is.",
            type: ['object', 'null'],
            additionalProperties: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } },
          },
          empty: {
            description: 'The tables whose rows are not copied (public.page_views).',
            type: ['array', 'null'],
            items: { type: 'string' },
          },
        },
      },
      environments: {
        description:
          "What each environment changes, over the app's settings above, if not in its own file next to this one (unobase-<name>.yaml). Named like its db/seeds/<name>/ folder.",
        type: ['object', 'null'],
        propertyNames: { pattern: ENVIRONMENT_NAME.source, not: { const: 'shared' } },
        properties: { local: blockSchema(true) },
        additionalProperties: blockSchema(false),
      },
    },
  });
}

/** The JSON schema of an environment's own file, unobase-<name>.yaml (environment.schema.json): its settings. */
export function environmentSchema(): Record<string, unknown> {
  return withLinks({
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'https://github.com/gridatek/unobase/blob/main/framework/packages/cli/environment.schema.json',
    title: 'unobase-<name>.yaml',
    description:
      "What one environment changes, over unobase.yaml's settings, in its own file next to it (docs/get-started/configuration.md). A key written empty is unset there. A value may take a variable's: ${NAME} or ${NAME:default}.",
    ...blockSchema(true),
  });
}

/** An environment's block in the schema: every setting but the emails, the local services' only in local. */
function blockSchema(local: boolean, emails = false): Record<string, unknown> {
  const section = (): Record<string, unknown> => ({ type: ['object', 'null'], additionalProperties: false, properties: {} });
  const block = section();
  for (const setting of SETTINGS.filter((s) => (local || !s.local) && (emails || !isTemplateKey(s.key)))) {
    const parts = setting.key.split('.');
    let node = block;
    for (const part of parts.slice(0, -1)) {
      // An app, or an email of the builder's: the same settings, whatever its name.
      if (part === '<name>') {
        const names = setting.key.startsWith(EACH_CUSTOM_EMAIL) ? CUSTOM_EMAIL_NAME : APP_NAME;
        node['propertyNames'] = { pattern: names.source };
        node = (node['additionalProperties'] ||= section()) as Record<string, unknown>;
        continue;
      }
      const properties = node['properties'] as Record<string, Record<string, unknown>>;
      properties[part] ??= section();
      node = properties[part]!;
    }
    (node['properties'] as Record<string, unknown>)[parts.at(-1)!] = settingSchema(setting);
  }
  return block;
}

function settingSchema(setting: Setting): Record<string, unknown> {
  const placeholder = { type: 'string', pattern: '\\$\\{' };
  const required = requiredWords(setting);
  const description = `${setting.description}${required ? ` ${required}` : ''}`;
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
  return { description, ...value };
}
