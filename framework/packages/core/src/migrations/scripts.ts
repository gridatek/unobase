import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { flywayChecksum } from './checksum.ts';

/** A migration script found in the project's `db/` folder, described the way Flyway does. */
export interface Script {
  kind: 'versioned' | 'repeatable';
  /** Versioned scripts only: the version as Flyway prints it (`1_1` becomes `1.1`). */
  version: string | null;
  /** From the file name, underscores replaced by spaces (`R__1_020_hello.sql` becomes `1 020 hello`). */
  description: string;
  /** Path relative to its location, as stored in the history table's `script` column. */
  script: string;
  /** Absolute path. */
  path: string;
  checksum: number;
}

/** The project's Flyway locations, the same as the migrate step (docs/database/migrations.md). */
export function locations(dbLocation: string, environment: string): string[] {
  return ['migrations', 'functions', 'policies', ...seedFolders(environment)].map((folder) => join(dbLocation, folder));
}

/**
 * The seeds the environment runs: shared/, then its own. None in production (docs/database/database-structure.md,
 * "Seeds"): its database changes on its own, and the data it needs goes in migrations.
 */
export function seedFolders(environment: string): string[] {
  return environment === 'production' ? [] : [join('seeds', 'shared'), join('seeds', environment)];
}

/** The version ends at the first `__` separator. */
const VERSIONED = /^V(.+?)__(.+)\.sql$/;
const REPEATABLE = /^R__(.+)\.sql$/;

/**
 * Finds the migration scripts in the locations, like Flyway: `.sql` files in each folder and its subfolders, named
 * `V<version>__<description>.sql` or `R__<description>.sql`. Other files (callbacks such as `afterMigrate.sql`) are
 * not migrations. Missing folders are skipped.
 *
 * @throws Error for a name Flyway would refuse, or a script containing a `${…}` placeholder (only callbacks may
 *   use placeholders, otherwise Flyway's checksum would depend on placeholder values)
 */
export function findScripts(folders: readonly string[]): Script[] {
  const scripts: Script[] = [];
  for (const folder of folders) {
    if (!existsSync(folder)) {
      continue;
    }
    for (const path of sqlFiles(folder)) {
      const name = path.slice(path.lastIndexOf(sep) + 1);
      const versioned = VERSIONED.exec(name);
      const repeatable = versioned ? null : REPEATABLE.exec(name);
      if (!versioned && !repeatable) {
        continue;
      }
      const content = readFileSync(path, 'utf8');
      if (content.includes('${')) {
        throw new Error(
          `${name}: placeholders (\${…}) are only allowed in the framework's callbacks, not in migrations, functions, policies or seeds`,
        );
      }
      let version: string | null = null;
      if (versioned) {
        version = versioned[1].replaceAll('_', '.');
        if (!/^\d+(\.\d+)*$/.test(version)) {
          throw new Error(`${name}: invalid version '${versioned[1]}' (only numbers separated by . or _)`);
        }
      }
      scripts.push({
        kind: versioned ? 'versioned' : 'repeatable',
        version,
        description: (versioned ? versioned[2] : repeatable![1]).replaceAll('_', ' '),
        script: relative(folder, path).split(sep).join('/'),
        path,
        checksum: flywayChecksum(content),
      });
    }
  }
  return scripts;
}

function sqlFiles(folder: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(folder).sort()) {
    const path = join(folder, entry);
    if (statSync(path).isDirectory()) {
      files.push(...sqlFiles(path));
    } else if (entry.endsWith('.sql')) {
      files.push(path);
    }
  }
  return files;
}

/**
 * A version's identity for comparison, like Flyway's MigrationVersion: numeric parts, trailing zeros ignored
 * (`1.0` equals `1`, `1.01` equals `1.1`).
 */
export function versionKey(version: string): string {
  const parts = version.split('.').map((part) => BigInt(part));
  while (parts.length > 1 && parts[parts.length - 1] === 0n) {
    parts.pop();
  }
  return parts.join('.');
}

/** Compares two versions numerically, part by part (`1.10` is after `1.9`). */
export function compareVersions(a: string, b: string): number {
  const pa = versionKey(a).split('.').map(BigInt);
  const pb = versionKey(b).split('.').map(BigInt);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0n;
    const y = pb[i] ?? 0n;
    if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}
