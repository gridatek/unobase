/**
 * The project's translations (docs/features/translations.md): `emails/translations/<locale>.json` in the Unobase folder, one
 * file per locale, with the texts of each email, where unobase.yaml has its template (`email.built-in.ub-verification`), and of
 * each page the backend writes, by name. The templates take them with `{{ t.<name> }}`.
 */
import { DOCS } from './docs.ts';

/** The texts by locale, then by email (`email.built-in.ub-verification`) or page (`home`), then by name. */
export type Translations = Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>>;

/** The longest locale BCP 47 asks to accept. */
const MAX_LENGTH = 35;

/** A locale as JavaScript writes it (`fr-ca`: `fr-CA`); undefined when it isn't one. */
export function canonicalLocale(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_LENGTH) return undefined;
  try {
    return Intl.getCanonicalLocales(value)[0];
  } catch {
    return undefined;
  }
}

/** Of `available`, the one for this locale: itself, else without its region (`fr-CA`: `fr`). */
export function closestLocale(locale: string, available: readonly string[]): string | undefined {
  for (let tag = locale; tag !== ''; tag = tag.slice(0, Math.max(tag.lastIndexOf('-'), 0))) {
    if (available.includes(tag)) return tag;
  }
  return undefined;
}

/** The file a region's file completes: `fr`'s for `fr-CA`. */
export const parentLocale = (locale: string, available: readonly string[]): string | undefined =>
  closestLocale(locale.slice(0, Math.max(locale.lastIndexOf('-'), 0)), available);

/** What a browser asks for (`Accept-Language`): its first locale that has a translation, else its first one. */
export function browserLocale(header: string | null | undefined, available: readonly string[]): string | null {
  const asked = (header ?? '')
    .split(',')
    .map((part) => {
      // Its weight is from 0 to 1, with three decimals at most: another one, and the locale isn't asked for.
      const [, tag, weight = '1'] = /^([a-z\d-]+)(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(part.trim()) ?? [];
      return { locale: canonicalLocale(tag), weight: Number(weight) };
    })
    .filter(({ locale, weight }) => locale !== undefined && weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .map(({ locale }) => locale!);
  return asked.find((locale) => closestLocale(locale, available)) ?? asked[0] ?? null;
}

/** What the texts are read from. */
interface Translated {
  translations: Translations;
  defaultLocale: string;
}

/** The locale it is written in: the closest that has a file, else the default's. '': there are no files. */
export function writtenLocale({ translations, defaultLocale }: Translated, locale: unknown): string {
  const locales = Object.keys(translations);
  return closestLocale(canonicalLocale(locale) ?? '', locales) ?? closestLocale(defaultLocale, locales) ?? '';
}

/** The texts of an email or a page, by name, and the `locale` they are in. */
export type Texts = Readonly<Record<string, string>> & { readonly locale: string };

/** `ub.texts()`. */
export function translatedTexts(
  config: Translated,
  name: string,
  locale: string | null | undefined,
  values: Readonly<Record<string, string | number>> = {},
): Texts {
  const written = writtenLocale(config, locale);
  if (written === '') {
    throw new Error(`ub.texts(): the backend has no translations: an emails/translations/ folder, then unobase build and unobase backend-config (${DOCS}/features/translations.md)`);
  }
  const parts = config.translations[written]!;
  if (!Object.hasOwn(parts, name)) {
    throw new Error(`ub.texts(): no "${name}" in emails/translations/ (${Object.keys(parts).join(', ')})`);
  }
  const given: Record<string, unknown> = { ...values, locale: written };
  const texts = Object.entries(parts[name]!).map(([key, text]) => [
    key,
    // One that isn't given stays as written: it shows on the page, which works.
    text.replace(/\{\{\s*(\w+)\s*\}\}/g, (variable, value: string) => (Object.hasOwn(given, value) ? String(given[value] ?? variable) : variable)),
  ]);
  return { ...Object.fromEntries(texts), locale: written };
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Texts by name, whose names may be those that every object has (`constructor`): one that isn't there is undefined. */
const byName = <T>(...from: (Readonly<Record<string, T>> | undefined)[]): Record<string, T> => Object.assign(Object.create(null), ...from);

/** A file's parts: each page by its name, each email by its key in unobase.yaml. */
function partsOf(file: string, content: Record<string, unknown>, problems: string[]): [string, unknown][] {
  return Object.entries(content).flatMap(([name, part]) => {
    if (name !== 'email') return [[name, part]];
    const misplaced = (where: string) => {
      problems.push(`${file}: ${where}: an email's texts are in email.built-in (Unobase's) or email.custom (yours), by its name`);
      return [];
    };
    if (!isMap(part)) return misplaced(name);
    return Object.entries(part).flatMap(([kind, emails]): [string, unknown][] =>
      (kind === 'built-in' || kind === 'custom') && isMap(emails)
        ? Object.entries(emails).map(([email, texts]) => [`email.${kind}.${email}`, texts])
        : misplaced(`email.${kind}`),
    );
  });
}

/**
 * The files' content by locale, checked, with `default-locale`: only what is right is kept, the rest is a problem. Each
 * file has the same texts, as nothing says which ones a page uses.
 */
export function readTranslations(files: Record<string, unknown>, defaultLocale: string, problems: string[]): Translations {
  const translations: Record<string, Record<string, Record<string, string>>> = {};
  const before = problems.length;
  for (const [locale, parts] of Object.entries(files)) {
    const file = `emails/translations/${locale}.json`;
    if (canonicalLocale(locale) !== locale) {
      problems.push(`${file}: a file is named like its locale, e.g. fr.json or fr-CA.json`);
      continue;
    }
    translations[locale] = byName();
    if (!isMap(parts)) {
      problems.push(`${file} must be the texts of each page or email: { "home": { "title": "…" } }`);
      continue;
    }
    for (const [part, texts] of partsOf(file, parts, problems)) {
      if (!isMap(texts)) {
        problems.push(`${file}: ${part} must be its texts by name: { "title": "…" }`);
        continue;
      }
      const kept = (translations[locale][part] = byName<string>());
      for (const [name, text] of Object.entries(texts)) {
        if (name === 'locale') problems.push(`${file}: ${part}.locale must have another name: t.locale is the locale used`);
        else if (typeof text === 'string') kept[name] = text;
        else problems.push(`${file}: ${part}.${name} must be a text`);
      }
    }
  }
  const locales = Object.keys(files);
  if (problems.length === before) problems.push(...missingTexts(translations));
  // A deployment's ${…}: the backend checks it, once it has its value.
  if (defaultLocale.includes('${')) return translations;
  if (defaultLocale !== '' && canonicalLocale(defaultLocale) !== defaultLocale) {
    problems.push(`default-locale must be a locale, e.g. en or fr-CA, got: ${defaultLocale}`);
  } else if (locales.length > 0 && defaultLocale === '') {
    problems.push('default-locale is required with an emails/translations/ folder: the locale of the users who have none');
  } else if (locales.length > 0 && !closestLocale(defaultLocale, locales)) {
    problems.push(`default-locale is ${defaultLocale}, but there is no emails/translations/${defaultLocale}.json`);
  }
  return translations;
}

/** The texts that a file doesn't have and another one does. A region's file only has what differs. */
function missingTexts(translations: Translations): string[] {
  const locales = Object.keys(translations);
  const missing = new Set<string>();
  for (const parts of Object.values(translations)) {
    for (const [part, texts] of Object.entries(parts)) {
      for (const name of Object.keys(texts)) {
        for (const other of locales) {
          if (translations[other]![part]?.[name] === undefined && !parentLocale(other, locales)) {
            missing.add(`emails/translations/${other}.json: ${part}.${name} is missing`);
          }
        }
      }
    }
  }
  return [...missing];
}

/** Each locale with all its texts: a region's file has only what differs from its language's. */
export function completeTranslations(translations: Translations): Translations {
  const locales = Object.keys(translations);
  const complete = (locale: string): Translations[string] => {
    const own = translations[locale]!;
    const parent = parentLocale(locale, locales);
    if (!parent) return own;
    const texts = byName(complete(parent));
    for (const [part, changed] of Object.entries(own)) texts[part] = byName(texts[part], changed);
    return texts;
  };
  return Object.fromEntries(locales.map((locale) => [locale, complete(locale)]));
}
