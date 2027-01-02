/** Validate templates in every environment and copy emails/translations/ beside each backend's config.yaml. */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { environmentSettings, readApps } from '@unobase/core/settings';

import { checkContent, embedEmailHtml, forBackend, noFolder, TRANSLATIONS_DIR, translationFiles, translationsSource } from './backend-config.ts';
import { CliError, type Project } from './project.ts';

/** Only replace outputs marked by this command. */
const WRITTEN = '# Written by unobase build';
const MARKER = '.unobase-build';

/** Check all environments and destinations before changing any of them. */
export function build(project: Project, env: NodeJS.ProcessEnv = process.env): string[] {
  const shared = environmentSettings({ ...project.config, environments: { shared: {} } }, 'shared', null);
  const backends = environmentNames(project, shared).map((name) => ({ name, ...forBackend(project, name, env) }));
  const folders = [...new Set(backends.flatMap(({ folder }) => folder ?? []))];
  if (folders.length === 0) throw noFolder(backends.at(-1)!.name, backends.at(-1)!);
  const source = translationsSource(project);
  checkSource(source);
  const translations = translationFiles(project);
  embedEmailHtml(project.unobase, shared);
  for (const backend of backends) checkContent(shared, backend, translations ?? {});

  const outputs = folders.map((folder) => join(folder, TRANSLATIONS_DIR))
    .filter((target) => checkOutput(source, target, translations !== undefined));
  for (const target of outputs) {
    if (existsSync(target)) rmSync(target, { recursive: true });
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, MARKER), WRITTEN);
    if (translations) cpSync(source, target, { recursive: true });
  }
  return outputs;
}

/**
 * The environments written, after unobase.yaml alone: what any other one has (`shared` is no environment's name). Not when
 * its apps are complete only with an environment's own file: no other one runs then.
 */
function environmentNames(project: Project, shared: Record<string, string>): string[] {
  const names = Object.keys(project.config.environments);
  if (names.length === 0) return ['production'];
  const problems: string[] = [];
  readApps(shared, problems);
  return problems.length === 0 ? ['shared', ...names] : names;
}

/** Check the whole tree once. Nested files belong to the app and can use any format. */
function checkSource(source: string): void {
  const folder = lstatSync(source, { throwIfNoEntry: false });
  if (!folder) return;
  if (!folder.isDirectory() || existsSync(join(source, MARKER))) {
    throw new CliError(`${source}: expected a source directory without a ${MARKER} file`);
  }
  for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isFile()) {
      throw new CliError(`${join(entry.parentPath, entry.name)}: only regular files and directories can be copied`);
    }
  }
}

/** Reserve only generated folders. Keep an empty output when the last locale goes away. */
function checkOutput(source: string, target: string, copy: boolean): boolean {
  if (relative(source, target) === '') return false;
  const stamp = join(target, MARKER);
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (!copy && !existsSync(stamp)) return false;
  if (target.startsWith(source + sep) || source.startsWith(target + sep)) {
    throw new CliError(`${target}: the build output must be outside ${source}`);
  }
  if (existing && (!existing.isDirectory() || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== WRITTEN)) {
    throw new CliError(`${target} is there already, not written by unobase build: move it, it would be lost`);
  }
  return true;
}
