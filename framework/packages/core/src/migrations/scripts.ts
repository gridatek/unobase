import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { flywayChecksum } from './checksum.ts';

/** A migration script found in the project's `db/` folder, described the way Flyway does. */
export interface Script {
  kind: 'versioned' | 'repeatable';
  /** Versioned scripts only: the version as Flyway prints it (`1_1` becomes `1.1`). */
  version: string | null;
  /** From the file name, underscores replaced by spaces (`R__2_020_hello.sql` becomes `2 020 hello`). */
  description: string;
  /** Path relative to its location, as stored in the history table's `script` column. */
  script: string;
  /** Absolute path. */
  path: string;
  checksum: number;
}

/** The project's Flyway locations, the same as the migrate step (docs/database/migrations.md). */
export function locations(dbLocation: string, environment: string): string[] {
  return migrationFolders(environment).map((folder) => join(dbLocation, folder));
}

/**
 * The seeds the environment runs: shared/, then its own. None in production (docs/database/database-structure.md,
 * "Seeds"): its database changes on its own, and the data it needs goes in migrations.
 */
export function migrationFolders(environment: string): string[] {
  const folders = ['migrations', 'functions'];
  if (environment !== 'production') folders.push('seeds/shared', `seeds/${environment}`);
  return folders;
}

/** The version ends at the first `__` separator. */
export function versionedScript(name: string): { version: string; description: string } | null {
  const match = /^V(.+?)__(.+)\.sql$/.exec(name);
  if (!match) return null;
  const version = match[1]!.replaceAll('_', '.');
  if (!/^\d+(\.\d+)*$/.test(version)) {
    throw new Error(`${name}: invalid version '${match[1]}' (only numbers separated by . or _)`);
  }
  return { version, description: match[2]! };
}

const REPEATABLE = /^R__(.+)\.sql$/;

/**
 * Finds the migration scripts in the locations, like Flyway: `.sql` files in each folder and its subfolders, named
 * `V<version>__<description>.sql` or `R__<description>.sql`. Other files (callbacks such as `afterMigrate.sql`) are
 * not migrations. Missing folders are skipped.
 *
 * @throws Error for a name Flyway would refuse
 */
export function findScripts(folders: readonly string[]): Script[] {
  const scripts: Script[] = [];
  for (const folder of folders) {
    if (!existsSync(folder)) {
      continue;
    }
    for (const path of sqlFiles(folder)) {
      const name = path.slice(path.lastIndexOf(sep) + 1);
      const versioned = versionedScript(name);
      const repeatable = versioned ? null : REPEATABLE.exec(name);
      if (!versioned && !repeatable) {
        continue;
      }
      scripts.push({
        kind: versioned ? 'versioned' : 'repeatable',
        version: versioned?.version ?? null,
        description: (versioned?.description ?? repeatable![1]).replaceAll('_', ' '),
        script: relative(folder, path).split(sep).join('/'),
        path,
        checksum: flywayChecksum(readFileSync(path, 'utf8')),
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
