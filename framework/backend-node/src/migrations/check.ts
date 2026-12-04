import type { Sql } from '../db.ts';
import { checkPublicSchema } from '../public-schema-guard.ts';
import { compareVersions, findScripts, locations, type Script, versionKey } from './scripts.ts';

/** Flyway's default schema: project tables and the history table live here, never in public. */
export const DEFAULT_SCHEMA = 'private';
const HISTORY_TABLE = `${DEFAULT_SCHEMA}.flyway_schema_history`;

/** A row of Flyway's history table. */
export interface AppliedMigration {
  installed_rank: number;
  version: string | null;
  description: string;
  type: string;
  script: string;
  checksum: number | null;
  success: boolean;
}

/** Thrown when the database does not match the project's `db/` folder. Lists every problem. */
export class DatabaseNotUpToDateError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      'Monobase refuses to start: the database is not up to date. ' +
        'Run the migrate step first (locally: nx run <project>:migrate). Problems:\n  - ' +
        problems.join('\n  - '),
    );
    this.name = 'DatabaseNotUpToDateError';
    this.problems = problems;
  }
}

/**
 * Startup check: the app never migrates (Flyway runs before it starts, see docs/migrations.md), it only verifies,
 * read-only, that the database matches the project's `db/` folder. The Node version of MigrationCheck.java.
 *
 * Fails when a migration is pending or failed, when a repeatable script (function, policy, seed) changed since it
 * was applied, when an applied versioned script was edited or is missing, or when a table exists in `public`.
 *
 * @param sql a connection pool using the application's account
 * @returns the number of applied migrations
 */
export async function verifyDatabase(sql: Sql, dbLocation: string, environment: string): Promise<number> {
  let scripts: Script[];
  try {
    scripts = findScripts(locations(dbLocation, environment));
  } catch (e) {
    throw new DatabaseNotUpToDateError([(e as Error).message]);
  }

  let applied: AppliedMigration[];
  try {
    applied = await sql<AppliedMigration[]>`
      SELECT installed_rank, version, description, type, script, checksum, success
      FROM private.flyway_schema_history
      ORDER BY installed_rank`;
  } catch (e) {
    // 42P01: no such table; 3F000: no such schema.
    const code = (e as { code?: string }).code;
    if (code === '42P01' || code === '3F000') {
      throw new DatabaseNotUpToDateError([`${HISTORY_TABLE} does not exist: the database was never migrated`]);
    }
    throw e;
  }

  const problems = compareWithHistory(scripts, applied);
  if (problems.length > 0) {
    throw new DatabaseNotUpToDateError(problems);
  }

  await checkPublicSchema(sql);
  return applied.filter((row) => row.success).length;
}

/**
 * Compares the local scripts with the history table, with the rules Flyway's `validate` applies by default
 * (docs/migrations.md#startup-check). Returns one message per problem, naming the script.
 */
export function compareWithHistory(scripts: readonly Script[], applied: readonly AppliedMigration[]): string[] {
  const problems: string[] = [];

  for (const row of applied) {
    if (!row.success) {
      problems.push(`${row.script}: failed migration (fix it, then run the migrate step again)`);
    }
  }

  // Versioned scripts: identified by version.
  const versioned = scripts.filter((s) => s.kind === 'versioned');
  const local = new Map<string, Script>();
  for (const script of versioned) {
    const key = versionKey(script.version!);
    const other = local.get(key);
    if (other) {
      problems.push(`${script.script}: more than one migration with version ${script.version} (also ${other.script})`);
    }
    local.set(key, script);
  }

  const appliedVersions = new Map<string, AppliedMigration>();
  for (const row of applied) {
    // SCHEMA is Flyway's own "created the schema" entry; BASELINE marks a version as applied.
    if (row.version !== null && row.success && row.type !== 'SCHEMA') {
      appliedVersions.set(versionKey(row.version), row);
    }
  }

  for (const script of versioned) {
    const row = appliedVersions.get(versionKey(script.version!));
    if (!row) {
      problems.push(`${script.script}: pending migration (not applied yet)`);
    } else if (row.type === 'BASELINE') {
      continue;
    } else if (row.checksum !== script.checksum) {
      problems.push(
        `${script.script}: changed after it was applied (checksum ${row.checksum} in the database, ` +
          `${script.checksum} locally). Applied migrations must not be edited: add a new one instead`,
      );
    } else if (row.description !== script.description) {
      problems.push(`${script.script}: description changed after it was applied (was '${row.description}')`);
    }
  }

  // Applied versions with no local script. Versions above every local one are "future" migrations, which Flyway
  // ignores by default (applied by a newer release of the app, during a rolling deploy).
  const latestLocal = versioned.map((s) => s.version!).sort(compareVersions).at(-1);
  for (const [key, row] of appliedVersions) {
    if (row.type === 'BASELINE' || local.has(key)) {
      continue;
    }
    if (latestLocal !== undefined && compareVersions(row.version!, latestLocal) <= 0) {
      problems.push(`${row.script}: applied to the database but not found locally`);
    }
  }

  // Repeatable scripts: identified by description; the last successful run counts.
  const lastRun = new Map<string, AppliedMigration>();
  for (const row of applied) {
    if (row.version === null && row.success && row.type !== 'SCHEMA') {
      lastRun.set(row.description, row);
    }
  }
  const repeatables = new Set<string>();
  for (const script of scripts.filter((s) => s.kind === 'repeatable')) {
    repeatables.add(script.description);
    const row = lastRun.get(script.description);
    if (!row) {
      problems.push(`${script.script}: pending (not applied yet)`);
    } else if (row.checksum !== script.checksum) {
      problems.push(`${script.script}: changed since it was applied`);
    }
  }
  for (const [description, row] of lastRun) {
    if (!repeatables.has(description)) {
      problems.push(`${row.script}: applied to the database but not found locally`);
    }
  }

  return problems;
}
