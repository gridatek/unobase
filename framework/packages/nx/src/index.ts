/**
 * @unobase/nx (docs/get-started/cli.md, "Nx"): each project's Unobase folder, the folder with its unobase.yaml, is an Nx project,
 * `<project>-unobase`, with no project.json: its targets are the unobase commands, run in that folder. Registered in
 * nx.json's plugins (`nx add @unobase/nx`); updated with the package, never copied.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';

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
  configTargetName?: string;
  backendConfigTargetName?: string;
  /** Only when the backend's config-dir is known, in the project and its environments: where unobase build writes content.yaml. */
  buildTargetName?: string;
  /** Only when unobase.yaml says where the types go (types.out). */
  typesTargetName?: string;
  typesCheckTargetName?: string;
  /** Only when a frontend has a config-dir, in the project or an environment: where unobase frontend-config writes config.json. */
  frontendConfigTargetName?: string;
}

export const name = '@unobase/nx';

/** Every target: the unobase command, and what it does. */
const TARGETS = {
  up: ['unobase up', 'Starts PostgreSQL, storage and Mailpit in Docker, then migrates'],
  down: ['unobase down', 'Stops the services; the data stays'],
  migrate: ['unobase migrate', "Applies the framework's SQL, then unobase/db/, to the database"],
  dbReset: ['unobase db-reset', 'Stops the services and deletes the data'],
  config: ['unobase config', 'The local settings, as the backend reads them'],
  backendConfig: ['unobase backend-config', "Writes the backend's config.yaml (its app's config-dir), the settings it reads"],
  build: ['unobase build', "Writes the backend's content.yaml, beside its config.yaml: the emails and the translations"],
  types: ['unobase types', "The project's TypeScript types, for the frontend and the backend (unobase.yaml's types)"],
  typesCheck: ['unobase types --check', 'Fails if the types are not up to date'],
  frontendConfig: ['unobase frontend-config', "Writes each frontend's config.json in its app's config-dir"],
} as const;

type TargetKey = keyof typeof TARGETS;

const DEFAULT_NAMES: Record<TargetKey, string> = {
  up: 'up',
  down: 'down',
  migrate: 'migrate',
  dbReset: 'db-reset',
  config: 'config',
  backendConfig: 'backend-config',
  build: 'build',
  types: 'types',
  typesCheck: 'types-check',
  frontendConfig: 'frontend-config',
};

/** A target's name: the option's (`upTargetName`), else its usual one. */
function targetName(key: TargetKey, options: UnobaseNxOptions | undefined): string {
  return (options?.[`${key}TargetName` as keyof UnobaseNxOptions] as string | undefined) ?? DEFAULT_NAMES[key];
}

function settings(file: string): Record<string, unknown> {
  return parse(readFileSync(file, 'utf8'), { schema: 'failsafe' }) ?? {};
}

/** The apps' settings in a block, by key (`apps.web.type`), written nested or with dots. */
function appSettings(block: unknown, path = ''): [string, string][] {
  if (typeof block === 'string') return block === '' ? [] : [[path, block]];
  if (!block || typeof block !== 'object' || Array.isArray(block)) return [];
  return Object.entries(block)
    .map(([key, value]): [string, unknown] => [path === '' ? key : `${path}.${key}`, value])
    .filter(([key]) => /^apps(\.|$)/.test(key))
    .flatMap(([key, value]) => appSettings(value, key));
}

/**
 * The files `unobase build` writes, from the workspace's root: content.yaml in the backend's config-dir of each environment.
 * None when Nx can't know them all (a variable, a folder outside the workspace): cached, they would not be restored.
 */
function contentFiles(root: string, written: [string, string][]): string[] {
  const servers = new Set(written.filter(([key, value]) => key.endsWith('.type') && value !== 'frontend').map(([key]) => key.replace(/type$/, 'config-dir')));
  const folders = written.filter(([key]) => servers.has(key)).map(([, folder]) => folder);
  const files = [...new Set(folders.map((folder) => posix.join(root, folder, 'content.yaml')))];
  return folders.some((folder) => folder.includes('${') || posix.isAbsolute(folder)) || files.some((file) => file.startsWith('../')) ? [] : files;
}

/** The Nx project of one unobase.yaml (`file`, from the workspace's root). */
export function unobaseProject(
  file: string,
  options: UnobaseNxOptions | undefined,
  context: Pick<CreateNodesContext, 'workspaceRoot'>,
): CreateNodesResult {
  const path = join(context.workspaceRoot, file);
  const data = settings(path);
  const project = typeof data['project'] === 'string' ? data['project'] : basename(dirname(dirname(file)));
  const types = data['types'] as { out?: unknown } | undefined;
  // The unobase folder is the Nx project; the commands run in it.
  const root = dirname(file).replaceAll('\\', '/');
  const keys: TargetKey[] = ['up', 'down', 'migrate', 'dbReset', 'config', 'backendConfig'];
  const out = types?.out;
  if (typeof out === 'string' || (Array.isArray(out) && out.length > 0)) {
    keys.push('types', 'typesCheck');
  }
  // The target can also be run with --env, even if local has no frontend.
  const folder = dirname(path);
  const files = readdirSync(folder).filter((name) => /^unobase-[a-z][a-z0-9-]*\.ya?ml$/.test(name));
  const written = [data, ...Object.values(data['environments'] ?? {}), ...files.map((name) => settings(join(folder, name)))].flatMap((block) => appSettings(block));
  const frontends = new Set(written.filter(([key, value]) => key.endsWith('.type') && value === 'frontend').map(([key]) => key.replace(/type$/, 'config-dir')));
  if (written.some(([key]) => frontends.has(key))) {
    keys.push('frontendConfig');
  }
  const contents = contentFiles(root, written);
  if (contents.length > 0) {
    keys.push('build');
  }
  const targets: Record<string, TargetConfiguration> = {};
  for (const key of keys) {
    const [command, description] = TARGETS[key];
    targets[targetName(key, options)] = {
      executor: 'nx:run-commands',
      // What it writes depends on the Unobase folder only, and on the command's version, which Nx counts itself.
      ...(key === 'build' && { cache: true, inputs: ['{projectRoot}/**/*', '^default'], outputs: contents.map((file) => `{workspaceRoot}/${file}`) }),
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
