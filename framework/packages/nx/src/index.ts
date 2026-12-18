/**
 * @unobase/nx (docs/get-started/cli.md, "Nx"): each project's Unobase folder, the folder with its unobase.yaml, is an Nx project,
 * `<project>-unobase`, with no project.json: its targets are the unobase commands, run in that folder. Registered in
 * nx.json's plugins (`nx add @unobase/nx`); updated with the package, never copied.
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import {
  createNodesFromFiles,
  type CreateNodes,
  type CreateNodesContext,
  type CreateNodesResult,
  type TargetConfiguration,
} from '@nx/devkit';
import { parse } from 'yaml';

/** The targets' names, each changeable in nx.json (`"options": { "upTargetName": "db-up" }`). */
export interface UnobaseNxOptions {
  upTargetName?: string;
  downTargetName?: string;
  migrateTargetName?: string;
  dbResetTargetName?: string;
  adminTargetName?: string;
  configTargetName?: string;
  backendConfigTargetName?: string;
  /** Only when unobase.yaml has its types settings: their files and name. */
  typesTargetName?: string;
  typesCheckTargetName?: string;
  /** Only when unobase.yaml has frontend.config-dir: where unobase frontend-config writes config.json. */
  frontendConfigTargetName?: string;
  /** Only when unobase.yaml has admin-frontend.config-dir: the admin page hosted on its own. */
  adminFrontendConfigTargetName?: string;
  /** Only when unobase.yaml has admin-backend.config-dir: an admin backend of the project's own. */
  adminBackendConfigTargetName?: string;
}

export const name = '@unobase/nx';

/** Every target: the unobase command, what it does, and whether it keeps running. */
const TARGETS = {
  up: ['unobase up', 'Starts PostgreSQL, storage and Mailpit in Docker, then migrates'],
  down: ['unobase down', 'Stops the services; the data stays'],
  migrate: ['unobase migrate', "Applies the framework's SQL, then unobase/db/, to the database"],
  dbReset: ['unobase db-reset', 'Stops the services and deletes the data'],
  admin: ['unobase admin', "The framework's admin on the project's database, in dev mode", 'continuous'],
  config: ['unobase config', 'The local settings, as the backend reads them'],
  backendConfig: ['unobase backend-config', "Writes the backend's config.yaml (backend.config-dir), the settings it reads"],
  types: ['unobase types', "The project's TypeScript types, for the frontend and the backend (unobase.yaml's types)"],
  typesCheck: ['unobase types --check', 'Fails if the types are not up to date'],
  frontendConfig: ['unobase frontend-config', "Writes the frontend's config.json in unobase.yaml's frontend.config-dir"],
  adminFrontendConfig: [
    'unobase frontend-config --admin',
    "Writes the admin page's config.json (admin-frontend.config-dir), when it is hosted on its own",
  ],
  adminBackendConfig: [
    'unobase backend-config --admin',
    "Writes the admin backend's config.yaml (admin-backend.config-dir), the settings it reads",
  ],
} as const;

type TargetKey = keyof typeof TARGETS;

const DEFAULT_NAMES: Record<TargetKey, string> = {
  up: 'up',
  down: 'down',
  migrate: 'migrate',
  dbReset: 'db-reset',
  admin: 'admin',
  config: 'config',
  backendConfig: 'backend-config',
  types: 'types',
  typesCheck: 'types-check',
  frontendConfig: 'frontend-config',
  adminFrontendConfig: 'admin-frontend-config',
  adminBackendConfig: 'admin-backend-config',
};

/** A target's name: the option's (`upTargetName`), else its usual one. */
function targetName(key: TargetKey, options: UnobaseNxOptions | undefined): string {
  return (options?.[`${key}TargetName` as keyof UnobaseNxOptions] as string | undefined) ?? DEFAULT_NAMES[key];
}

/** The Nx project of one unobase.yaml (`file`, from the workspace's root). */
export function unobaseProject(
  file: string,
  options: UnobaseNxOptions | undefined,
  context: Pick<CreateNodesContext, 'workspaceRoot'>,
): CreateNodesResult {
  const data = (parse(readFileSync(join(context.workspaceRoot, file), 'utf8')) ?? {}) as Record<string, unknown>;
  const project = typeof data['project'] === 'string' ? data['project'] : basename(dirname(dirname(file)));
  const types = data['types'] as { out?: unknown; name?: unknown } | undefined;
  // The unobase folder is the Nx project; the commands run in it.
  const root = dirname(file).replaceAll('\\', '/');
  const keys: TargetKey[] = ['up', 'down', 'migrate', 'dbReset', 'admin', 'config', 'backendConfig'];
  const out = types?.out;
  if ((typeof out === 'string' || (Array.isArray(out) && out.length > 0)) && typeof types?.name === 'string') {
    keys.push('types', 'typesCheck');
  }
  const frontend = data['frontend'] as { 'config-dir'?: unknown } | undefined;
  if (typeof frontend?.['config-dir'] === 'string') keys.push('frontendConfig');
  const adminFrontend = data['admin-frontend'] as { 'config-dir'?: unknown } | undefined;
  if (typeof adminFrontend?.['config-dir'] === 'string') keys.push('adminFrontendConfig');
  const adminBackend = data['admin-backend'] as { 'config-dir'?: unknown } | undefined;
  if (typeof adminBackend?.['config-dir'] === 'string') keys.push('adminBackendConfig');
  const targets: Record<string, TargetConfiguration> = {};
  for (const key of keys) {
    const [command, description, continuous] = TARGETS[key] as readonly [string, string, string?];
    targets[targetName(key, options)] = {
      executor: 'nx:run-commands',
      ...(continuous ? { continuous: true } : {}),
      options: { command, cwd: root },
      metadata: { description, technologies: ['unobase'] },
    };
  }
  return {
    projects: {
      [root]: {
        name: `${project}-unobase`,
        projectType: 'library',
        tags: [`project:${project}`, 'type:unobase'],
        targets,
      },
    },
  };
}

/** Every folder with a unobase.yaml (or .yml), outside node_modules: Nx's glob skips it, and what git ignores. */
export const createNodes: CreateNodes<UnobaseNxOptions> = [
  '**/unobase.{yaml,yml}',
  (files, options, context) =>
    createNodesFromFiles((file, opts, ctx) => unobaseProject(file, opts, ctx), files, options, context),
];

/** The same, for Nx versions that read this name. */
export const createNodesV2 = createNodes;
