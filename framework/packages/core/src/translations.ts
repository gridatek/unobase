/**
 * The project's translations (docs/features/translations.md): `translations/<locale>.json` in the Unobase folder, one
 * file per locale, with the texts of each email by name. The templates take them with `{{ t.<name> }}`.
 */

/** The texts by locale, then by email, then by name. */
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
      const [tag, weight = '1'] = part.trim().split(/\s*;\s*q=/i);
      return { locale: canonicalLocale(tag), weight: Number(weight) };
    })
    .filter(({ locale, weight }) => locale !== undefined && weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .map(({ locale }) => locale!);
  return asked.find((locale) => closestLocale(locale, available)) ?? asked[0] ?? null;
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The files' content by locale, checked, with `default-locale`: only what is right is kept, the rest is a problem. */
export function readTranslations(files: Record<string, unknown>, defaultLocale: string, problems: string[]): Translations {
  const translations: Record<string, Record<string, Record<string, string>>> = {};
  for (const [locale, emails] of Object.entries(files)) {
    const file = `translations/${locale}.json`;
    if (canonicalLocale(locale) !== locale) {
      problems.push(`${file}: a file is named like its locale, e.g. fr.json or fr-CA.json`);
      continue;
    }
    translations[locale] = {};
    if (!isMap(emails)) {
      problems.push(`${file} must be the texts of each email: { "verification": { "title": "…" } }`);
      continue;
    }
    for (const [email, texts] of Object.entries(emails)) {
      if (!isMap(texts)) {
        problems.push(`${file}: ${email} must be its texts by name: { "title": "…" }`);
        continue;
      }
      const kept: Record<string, string> = (translations[locale][email] = {});
      for (const [name, text] of Object.entries(texts)) {
        if (typeof text === 'string') kept[name] = text;
        else problems.push(`${file}: ${email}.${name} must be a text`);
      }
    }
  }
  const locales = Object.keys(files);
  // A deployment's ${…}: the backend checks it, once it has its value.
  if (defaultLocale.includes('${')) return translations;
  if (defaultLocale !== '' && canonicalLocale(defaultLocale) !== defaultLocale) {
    problems.push(`default-locale must be a locale, e.g. en or fr-CA, got: ${defaultLocale}`);
  } else if (locales.length > 0 && defaultLocale === '') {
    problems.push('default-locale is required with a translations/ folder: the locale of the users who have none');
  } else if (locales.length > 0 && !closestLocale(defaultLocale, locales)) {
    problems.push(`default-locale is ${defaultLocale}, but there is no translations/${defaultLocale}.json`);
  }
  return translations;
}

/** Each locale with all its texts: a region's file has only what differs from its language's. */
export function completeTranslations(translations: Translations): Translations {
  const locales = Object.keys(translations);
  const complete = (locale: string): Translations[string] => {
    const own = translations[locale]!;
    const parent = parentLocale(locale, locales);
    if (!parent) return own;
    const texts = { ...complete(parent) };
    for (const [email, changed] of Object.entries(own)) texts[email] = { ...texts[email], ...changed };
    return texts;
  };
  return Object.fromEntries(locales.map((locale) => [locale, complete(locale)]));
}
