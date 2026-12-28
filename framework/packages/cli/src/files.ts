/**
 * `unobase new …`: a new SQL file with the next number (docs/database/database-structure.md, "Naming"), and a starting
 * content to fill in.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

import { DOCS, versionedScript } from '@unobase/core/settings';

import { addEnvironment } from './config.ts';
import { CliError, inFolder, type Project } from './project.ts';

export type FileKind = 'migration' | 'function' | 'seed';

/** The usual environments; a project may add its own: `--env qa` makes `unobase/db/seeds/qa` (docs/get-started/configuration.md). */
export const ENVIRONMENTS = ['local', 'staging', 'production'] as const;
/** An environment's name: lowercase letters, digits and dashes (the backend's rule for `UB_ENV`). */
export const ENVIRONMENT_NAME = /^[a-z][a-z0-9-]*$/;

/** A file name part: lowercase snake_case, from any words ("Add invoices" → add_invoices). */
export function slug(name: string): string {
  const value = name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(value)) {
    throw new CliError(`The name must start with a letter: ${JSON.stringify(name)}`);
  }
  return value;
}

function migration(file: string) {
  try {
    return versionedScript(basename(file));
  } catch (e) {
    throw new CliError((e as Error).message);
  }
}

/** The next migration version: one more than the highest V<n>__ in the folder (1 when there is none). */
export function nextVersion(files: string[]): number {
  let max = 0;
  for (const file of files) {
    const script = migration(file);
    if (script) max = Math.max(max, Number(script.version.split('.')[0]));
  }
  if (!Number.isSafeInteger(max + 1)) throw new CliError('The next migration number is too large to generate');
  return max + 1;
}

/** The next order of a repeatable group: the next multiple of 10 above the highest R__<group>_<order>_ (010 first). */
export function nextOrder(files: string[], group: number): string {
  let max = 0;
  for (const file of files) {
    const match = new RegExp(`^R__${group}_(\\d{3})_`).exec(file);
    if (match) max = Math.max(max, Number(match[1]));
  }
  const next = (Math.floor(max / 10) + 1) * 10;
  if (next > 999) {
    throw new CliError(`No order number left after ${max} in group ${group}: renumber the files of this folder.`);
  }
  return String(next).padStart(3, '0');
}

export interface NewFile {
  /** The folder, relative to db/. */
  folder: string;
  fileName: string;
  content: string;
}

/** The file `unobase new <kind> <name>` creates, given the files already in its folder. */
export function plan(kind: FileKind, name: string, existing: string[], env = 'shared'): NewFile {
  const id = slug(name);
  switch (kind) {
    case 'migration':
      return {
        folder: 'migrations',
        fileName: `V${nextVersion(existing)}__${id}.sql`,
        content: `-- Runs once, then never changes: a change is a new migration. A table of each user's rows, with the policy that keeps them
-- theirs (${DOCS}/get-started/first-table.md):
--
-- CREATE TABLE public.notes (
--     id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
--     owner_id   uuid NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
--     text       text NOT NULL
-- );
-- ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
-- CREATE POLICY own_notes ON public.notes
--     USING (owner_id = ub.user_id())
--     WITH CHECK (owner_id = ub.user_id());

`,
      };
    case 'function':
      return {
        folder: 'functions',
        fileName: `R__2_${nextOrder(existing, 2)}_${id}.sql`,
        content: `-- Exposed at POST /api/rpc/${id}: functions in the fn schema are the API (${DOCS}/contributing/architecture.md).
-- ub.user_id() is the logged-in user: to read or change their own rows only, WHERE owner_id = ub.user_id().
-- It needs a login: for visitors too, add @public to the comment below, on a line of its own (E'…\\n@public').
CREATE OR REPLACE FUNCTION fn.${id}()
RETURNS text
LANGUAGE sql
STABLE
AS $$
    SELECT 'TODO'
$$;

COMMENT ON FUNCTION fn.${id}() IS 'TODO: what it does (shown in the API documentation).';
`,
      };
    case 'seed': {
      if (env === 'production') {
        throw new CliError(
          'Seeds never run in production: put the data production needs in a migration (unobase new migration <name>)',
        );
      }
      const shared = env === 'shared';
      if (!shared && !(ENVIRONMENTS as readonly string[]).includes(env) && !ENVIRONMENT_NAME.test(env)) {
        throw new CliError(
          `--env must be shared, ${ENVIRONMENTS.join(', ')} or the project's own (lowercase letters, digits and dashes); got: ${env}`,
        );
      }
      const group = shared ? 3 : 4;
      return {
        folder: `seeds/${env}`,
        fileName: `R__${group}_${nextOrder(existing, group)}_${id}.sql`,
        content: `-- ${words(id)}: data for ${shared ? 'every environment' : `the ${env} environment only (UB_ENV=${env})`}.
-- Repeatable: runs again when this file changes, so it must be safe to run more than once (ON CONFLICT DO NOTHING).

`,
      };
    }
  }
}

/** Creates the file; returns its path relative to the project. */
export function createFile(project: Project, kind: FileKind, name: string, env?: string): string {
  const dryRun = plan(kind, name, [], env); // the folder, before reading it
  const folder = join(project.db, dryRun.folder);
  const existing = existsSync(folder) ? readdirSync(folder, { encoding: 'utf8', recursive: kind === 'migration' }) : [];
  const file = plan(kind, name, existing, env);
  const id = slug(name);
  const sameName = existing.find((file) => kind === 'migration'
    ? migration(file)?.description === id
    : file.replace(/^R__\d_\d{3}_/, '') === `${id}.sql`);
  if (sameName) {
    throw new CliError(`${inFolder(project, 'db', file.folder, sameName)} already exists: pick another name.`);
  }
  mkdirSync(folder, { recursive: true });
  const path = join(folder, file.fileName);
  writeFileSync(path, file.content, { flag: 'wx' });
  // A new environment: it runs with unobase.yaml's settings; without any there, it gets a file of its own (or a block).
  const app = Object.keys(project.config.settings).length > 0;
  if (kind === 'seed' && env && env !== 'shared' && env !== 'local' && !app && !project.config.environments[env]) {
    addEnvironment(project.unobase, env);
  }
  // From the Unobase folder, where the command runs.
  return relative(project.unobase, path).replaceAll('\\', '/');
}

const words = (id: string): string => {
  const text = id.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};
