/**
 * `unobase build` (docs/get-started/cli.md): content.yaml, beside the backend's config.yaml: the project's emails and
 * translations, moved there as unobase.yaml, `emails/` and `translations/` have them. A step of the app's build, which
 * the backend needs as its code; config.yaml, an environment's settings, is unobase backend-config's.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { CONTENT_SETTINGS, environmentSettings, isTemplateKey, readApps, readEmailTemplates, readTranslations } from '@unobase/core/settings';

import { CONTENT_FILE, forBackend, noFolder, translationFiles, write } from './backend-config.ts';
import { CliError, inFolder, type Project } from './project.ts';

/** Its first line's start: a file without it is the builder's. */
const WRITTEN = '# Written by unobase build';

/**
 * Writes content.yaml, the same for every environment, in the folder of each; returns the files. Always, even without an
 * email nor a translation: one removed would stay in the file of before.
 */
export function build(project: Project, env: NodeJS.ProcessEnv = process.env): string[] {
  const shared = environmentSettings({ ...project.config, environments: { shared: {} } }, 'shared', null);
  const backends = environmentNames(project, shared).map((name) => ({ name, ...forBackend(project, name, env) }));
  const files = [...new Set(backends.flatMap(({ folder }) => (folder === undefined ? [] : [join(folder, CONTENT_FILE)])))];
  if (files.length === 0) throw noFolder(backends.at(-1)!.name, backends.at(-1)!);
  // Read the templates once so every environment checks the exact content that will be written.
  const emails = Object.fromEntries(Object.entries(shared).filter(([key]) => isTemplateKey(key)));
  embedEmailHtml(project.unobase, emails);
  const translations = readTranslationFiles(project);
  for (const backend of backends) checkContent(emails, backend, translations);
  for (const file of files) {
    if (existsSync(file) && !readFileSync(file, 'utf8').startsWith(WRITTEN)) {
      throw new CliError(`${file} is there already, not written by unobase build: move it, it would be lost`);
    }
  }
  // By the keys of the backend's file, where an app with pages is one of the frontends.
  const settings = Object.fromEntries(Object.entries(emails).map(([key, value]) => [key.replace(/^apps\./, 'frontends.'), value]));
  return files.map((file) =>
    write(project, settings, CONTENT_SETTINGS, Object.keys(translations).length > 0 ? { translations } : {}, file, [
      `${WRITTEN} from ${inFolder(project, project.config.file)}: the project's emails and translations, which the backend`,
      '# reads with config.yaml, beside it. Change them in the Unobase folder, then write it again.',
    ]),
  );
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

/** Checks the shared emails and translations with an environment's apps and locale. */
function checkContent(emails: Record<string, string>, { variables, place, apps }: ReturnType<typeof forBackend>, translations: Record<string, unknown>): void {
  const problems: string[] = [];
  const texts = readTranslations(translations, variables['default-locale'] ?? '', problems);
  readEmailTemplates(emails, problems, texts, 'apps', apps.pages);
  if (problems.length) throw new CliError(`${place}: ${problems.join('\n  ')}`);
}

/** Each `html-file` as its `html`, so a deployment needs no other file. Never expand environment variables from a designer's file. */
function embedEmailHtml(folder: string, settings: Record<string, string>): void {
  for (const [key, file] of Object.entries(settings)) {
    if (!isTemplateKey(key) || !key.endsWith('.html-file')) continue;
    const html = key.replace(/-file$/, '');
    if (settings[html]) throw new CliError(`${key} and ${html} cannot both be set`);
    if (isAbsolute(file) || !file.endsWith('.html')) {
      throw new CliError(`${key}: expected a relative .html path in the Unobase folder`);
    }
    try {
      const root = realpathSync(folder);
      const path = realpathSync(resolve(root, file));
      const local = relative(root, path);
      if (isAbsolute(local) || local.startsWith('..' + sep) || !path.endsWith('.html') || !statSync(path).isFile()) {
        throw new CliError(`${key}: expected an .html file inside the Unobase folder`);
      }
      const content = readFileSync(path, 'utf8');
      if (!content.trim() || content.includes('${')) {
        throw new CliError(`${key}: ${file} must contain HTML without environment references. Use {{ link }} for links.`);
      }
      settings[html] = content;
      delete settings[key];
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw new CliError(`${key}: cannot read ${file} (${(error as Error).message})`);
    }
  }
}

/** The translations, by locale. */
function readTranslationFiles(project: Project): Record<string, unknown> {
  return Object.fromEntries(
    translationFiles(project).map((file) => {
      try {
        return [file.slice(0, -'.json'.length), JSON.parse(readFileSync(join(project.unobase, 'translations', file), 'utf8'))];
      } catch (error) {
        throw new CliError(`translations/${file}: not valid JSON (${(error as Error).message})`);
      }
    }),
  );
}
