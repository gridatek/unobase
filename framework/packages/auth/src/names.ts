/**
 * Better Auth's tables and columns, named as the framework's own (docs/auth/better-auth.md, "Database"), with its own
 * options for it: `session.userId` is `ub.sessions.user_id`, without quotes in SQL. In its code and its API, its names stay.
 */
import type { BetterAuthPlugin } from 'better-auth';
import { getAuthTables } from 'better-auth/db';

/** `requirePKCE` is `require_pkce`. */
const column = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/** `twoFactor` is `two_factors`, `walletAddress` is `wallet_addresses`, `jwks` stays. */
function table(model: string): string {
  const name = column(model);
  if (/(ss|x|ch|sh)$/.test(name)) return `${name}es`;
  if (name.endsWith('s')) return name;
  return /[^aeiou]y$/.test(name) ? `${name.slice(0, -1)}ies` : `${name}s`;
}

const CORE = getAuthTables({ rateLimit: { storage: 'database' } });

/** The names of one of its own tables, for its options (`user: named('user')`). */
export function named(model: 'user' | 'session' | 'account' | 'verification' | 'rateLimit') {
  const fields = Object.keys(CORE[model]!.fields).map((name) => [name, column(name)]);
  return { modelName: table(model), fields: Object.fromEntries(fields) as Record<string, string> };
}

/** A plugin with its tables, and the columns it adds to others, named so; a name given to the plugin itself is kept. */
export function withNames<P extends BetterAuthPlugin>(plugin: P): P {
  if (!plugin.schema) return plugin;
  const schema = Object.entries(plugin.schema).map(([model, { modelName, fields, ...rest }]) => [
    model,
    {
      ...rest,
      // A table of its own options (user: named('user')) has its name from there.
      ...(!(model in CORE) && { modelName: modelName && modelName !== model ? modelName : table(model) }),
      fields: Object.fromEntries(
        Object.entries(fields).map(([name, field]) => {
          const given = field.fieldName && field.fieldName !== name;
          return [name, given ? field : { ...field, fieldName: column(name) }];
        }),
      ),
    },
  ]);
  return { ...plugin, schema: Object.fromEntries(schema) };
}
