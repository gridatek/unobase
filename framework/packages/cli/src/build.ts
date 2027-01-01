/**
 * `unobase build` (docs/get-started/cli.md): content.yaml, beside the backend's config.yaml: the project's emails and
 * translations, moved there as unobase.yaml, `emails/` and `translations/` have them. A step of the app's build, which
 * the backend needs as its code; config.yaml, an environment's settings, is unobase backend-config's.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { CONTENT_SETTINGS, isTemplateKey, readEmailTemplates, readTranslations } from '@unobase/core/settings';

import { byBackendKey, CONTENT_FILE, forBackend, hasContent, noFolder, translationFiles, write } from './backend-config.ts';
import { CliError, inFolder, type Project } from './project.ts';

/**
 * Writes content.yaml for every environment, whose emails are the same: in the folder of each. Returns the files: none when
 * the project has neither emails nor translations of its own.
 */
export function build(project: Project, env: NodeJS.ProcessEnv = process.env): string[] {
  const { settings: shared, environments } = project.config;
  // production may have nothing of its own to write: unobase.yaml's settings.
  const names = new Set([...(Object.keys(shared).length > 0 ? ['production'] : []), ...Object.keys(environments)]);
  const backends = [...names].map((name) => ({ name, ...forBackend(project, name, env) }));
  if (!backends.some(({ variables }) => hasContent(project, variables))) return [];
  const placed = backends.filter(({ folder }) => folder !== undefined);
  if (placed.length === 0) throw noFolder(backends[0]!.name, backends[0]!);
  // All of them checked before one is written.
  const translations = readTranslationFiles(project);
  const files = new Map(placed.map(({ variables, apps, folder }) => [join(folder!, CONTENT_FILE), contentOf(project, variables, apps, translations)]));
  return [...files].map(([file, settings]) =>
    write(project, settings, CONTENT_SETTINGS, Object.keys(translations).length > 0 ? { translations } : {}, file, [
      `# Written by unobase build from ${inFolder(project, project.config.file)}: the project's emails and translations, which the backend`,
      '# reads with config.yaml, beside it. Change them in the Unobase folder, then write it again.',
    ]),
  );
}

/** The emails, checked, by the keys of the backend's file. */
function contentOf(
  project: Project,
  variables: Record<string, string>,
  apps: ReturnType<typeof forBackend>['apps'],
  translations: Record<string, unknown>,
): Record<string, string> {
  embedEmailHtml(project.unobase, variables);
  const problems: string[] = [];
  const texts = readTranslations(translations, variables['default-locale'] ?? '', problems);
  readEmailTemplates(variables, problems, texts, 'apps', apps.pages);
  if (problems.length) throw new CliError(problems.join('\n  '));

  const settings = byBackendKey(variables, apps);
  if (settings['main-frontend'] === undefined) {
    // One server for the pages and the API. The backend doesn't know its app's name: an email that says it opens it.
    for (const key of Object.keys(settings).filter((each) => /^email\.custom\.[^.]+\.app$/.test(each))) {
      if (settings[key]!.includes('${')) throw new CliError(`${key}: no variable here, ${apps.server} is the only app: write its name, or leave it out`);
      delete settings[key];
    }
  }
  return settings;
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
