/** What the files the CLI generates share: the project's name, number and layout, its ports, the version. */
import { readFileSync } from 'node:fs';

import type { PackageManager } from './package-manager.ts';

export type Layout = 'repository' | 'standalone';

/** This package's folder: src/ in this repository, dist/ in the npm package, both one level down. */
const PACKAGE_DIR = new URL('..', import.meta.url);

/** The version of @unobase/cli, and of the backend packages (released together): a standalone project depends on it. */
export const VERSION = (JSON.parse(readFileSync(new URL('package.json', PACKAGE_DIR), 'utf8')) as { version: string })
  .version;

export const DOCS = 'https://github.com/klagrida/unobase/blob/main/docs';

/** Everything about the project that its files depend on. */
export interface NewProject {
  /** Folder and Compose name, e.g. `my-shop`. */
  name: string;
  /** For PostgreSQL names (database, accounts, bucket): `my_shop`. */
  id: string;
  /** Its number: ports 10000 + 100 × number + 0…99. */
  number: number;
  layout: Layout;
  /** The builder's (standalone): npm or pnpm. In the repository, npm. */
  packageManager: PackageManager;
  /** Its Unobase folder's name (unobase.yaml, db/): `unobase` by default. */
  folder?: string;
}

export const port = (p: NewProject, offset: number) => 10000 + p.number * 100 + offset;
export const pascal = (name: string) => name.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());
