/**
 * Better Auth's plugins in a Unobase app (docs/auth/plugins.md): `auth({ plugins: [organization()] })`. Their tables are in
 * `ub`, named as the framework names its own, made by a migration of the project; their endpoints are under `/auth`, for
 * Better Auth's own client.
 */
import { ConfigError } from '@unobase/core/internal';
import type { BetterAuthOptions, BetterAuthPlugin } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';

/** The plugins Unobase runs itself, by id, and what turns each on. */
const OURS: Record<string, string> = {
  'two-factor': 'auth.two-factor.enabled',
  passkey: 'auth.passkeys.enabled',
  'email-otp': 'auth.email-login.enabled',
  'oauth-provider': 'auth.login-server',
  jwt: 'auth.login-server',
  bearer: 'always on',
  'one-time-token': 'always on',
};

/** Better Auth's own tables: ours have their names already; a plugin only adds columns to them. */
const CORE_TABLES = new Set(['user', 'session', 'account', 'verification', 'rateLimit']);

/** The plugins given to `auth()`, checked, on tables and columns named as the framework's. */
export function projectPlugins(plugins: readonly BetterAuthPlugin[]): BetterAuthPlugin[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const { id } of plugins) {
    if (OURS[id]) problems.push(`auth: the plugin ${id} is Unobase's own (${OURS[id]}): don't give it`);
    if (ids.has(id)) problems.push(`auth: the plugin ${id} is given twice`);
    ids.add(id);
  }
  if (problems.length > 0) throw new ConfigError(problems);
  return plugins.map(inSnakeCase);
}

/** `teamMember.userId` is `ub.team_members.user_id`, unless the plugin was given another name. */
function inSnakeCase(plugin: BetterAuthPlugin): BetterAuthPlugin {
  if (!plugin.schema) return plugin;
  const schema = Object.entries(plugin.schema).map(([model, table]) => {
    const fields = Object.entries(table.fields).map(([name, field]) => {
      const given = field.fieldName && field.fieldName !== name;
      return [name, given ? field : { ...field, fieldName: snakeCase(name) }];
    });
    const given = table.modelName && table.modelName !== model;
    const modelName = CORE_TABLES.has(model) || given ? {} : { modelName: plural(snakeCase(model)) };
    return [model, { ...table, ...modelName, fields: Object.fromEntries(fields) }];
  });
  return { ...plugin, schema: Object.fromEntries(schema) };
}

export const snakeCase = (name: string): string => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export function plural(name: string): string {
  if (/(ss|x|ch|sh)$/.test(name)) return `${name}es`;
  if (name.endsWith('s')) return name;
  return /[^aeiou]y$/.test(name) ? `${name.slice(0, -1)}ies` : `${name}s`;
}

/**
 * Whether a path is one of the plugins' endpoints, which Better Auth answers itself. With plugins, `/auth/get-session` too:
 * their client asks it who is logged in. The rest of Better Auth's own endpoints stay closed: ours are the one way.
 */
export function pluginPaths(plugins: readonly BetterAuthPlugin[]): (path: string) => boolean {
  if (plugins.length === 0) return () => false;
  const paths = plugins
    .flatMap((plugin) => Object.values(plugin.endpoints ?? {}))
    .map((endpoint) => (endpoint as { path?: string }).path)
    .filter((path) => typeof path === 'string');
  const patterns = ['/get-session', ...paths].map((path) => {
    const parts = path.split('/').map((part) => {
      if (part.startsWith('**')) return '.+';
      return part.startsWith(':') || part === '*' ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    });
    return new RegExp(`^/auth${parts.join('/')}$`);
  });
  return (path) => patterns.some((pattern) => pattern.test(path));
}

/**
 * No start on a database without the tables and columns Better Auth uses: a plugin's, or a newer Better Auth's. The error
 * has the SQL of the migration to add. Read-only.
 */
export async function checkTables(options: BetterAuthOptions): Promise<void> {
  const plan = await getMigrations(options, { throwOnUnsafe: false });
  if (plan.toBeCreated.length === 0 && plan.toBeAdded.length === 0) return;
  const missing = [
    ...plan.toBeCreated.map(({ table }) => `ub.${table}`),
    ...plan.toBeAdded.map(({ table, fields }) => `ub.${table} (${Object.keys(fields).join(', ')})`),
  ];
  const statements = (await plan.compileMigrations())
    .split(';\n\n')
    .filter((statement) => !statement.startsWith('create schema'))
    .map((statement) => `${onLines(statement.replace(/;$/, ''))};`);
  const warnings = plan.unsafeChanges.map((change) => `-- ${change}\n`);
  throw new Error(
    `Unobase: the database misses what Better Auth uses, for a plugin of auth() or in a newer version: ${missing.join(', ')}. ` +
      'Put this SQL in a new migration (db/migrations), then run it (docs/auth/plugins.md):\n\n' +
      `${warnings.join('')}${statements.join('\n\n')}\n`,
  );
}

/** A `create table` with a column a line. */
function onLines(statement: string): string {
  const table = /^(create table [^(]+\()(.*)\)$/s.exec(statement);
  return table ? `${table[1]}\n    ${table[2]!.replaceAll(/, (?=")/g, ',\n    ')}\n)` : statement;
}
