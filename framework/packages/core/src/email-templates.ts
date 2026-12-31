import { completeTranslations, parentLocale, type Translations } from './translations.ts';

/** The YAML names match the email kinds of ub.send_auth_email with dashes in place of underscores. */
export const AUTH_EMAIL_VARIABLES = {
  verification: ['to', 'link'],
  'password-reset': ['to', 'link'],
  'email-login': ['to', 'link', 'code'],
  'passkey-added': ['to', 'link', 'passkeyName'],
  'provider-linked': ['to', 'link', 'providerName'],
  'two-factor-enabled': ['to', 'link'],
  'two-factor-disabled': ['to', 'link'],
  'recovery-code-used': ['to', 'link', 'codesLeft'],
  'account-exists': ['to', 'link'],
  'password-changed': ['to', 'link'],
  'email-change': ['to', 'link', 'newEmail'],
  'account-deleted': ['to', 'link'],
} as const;

export type EmailTemplates = Partial<
  Record<
    keyof typeof AUTH_EMAIL_VARIABLES,
    {
      subject?: string;
      text?: string;
      html?: string;
    }
  >
>;

/** `{{ link }}`, a variable, or `{{ t.title }}`, the email's text of that name in the user's locale. */
export const EMAIL_PLACEHOLDER = /\{\{\s*(t\.[\w-]+|\w+)\s*\}\}/g;

const TEXT = /\{\{\s*t\.([\w-]+)\s*\}\}/g;
const isShort = (value: string): boolean => [...value].length <= 998;
const isSubject = (value: string): boolean =>
  value.trim() !== '' && !/[\r\n]/.test(value) && isShort(value) && !value.includes('{{');

/**
 * Check the templates before the worker takes its first job, and that each locale has their texts. Omitted parts keep the
 * queued defaults.
 */
export function readEmailTemplates(
  read: (key: string) => string,
  problems: string[],
  translations: Translations = {},
): EmailTemplates {
  const templates: EmailTemplates = {};
  const locales = Object.keys(translations);
  const complete = completeTranslations(translations);
  for (const [name, own] of Object.entries(AUTH_EMAIL_VARIABLES)) {
    const variables: readonly string[] = locales.length > 0 ? [...own, 'locale'] : own;
    /** `source`'s variables are known and its braces closed; `{{ t.… }}` only in a template. */
    const check = (where: string, source: string, texts: boolean) => {
      const literal = source.replace(EMAIL_PLACEHOLDER, (_, key: string) => {
        if (!variables.includes(key) && !(texts && key.startsWith('t.'))) problems.push(`${where}: unknown variable "${key}"`);
        return '';
      });
      if (!source.trim() || literal.includes('{{')) problems.push(`${where}: invalid email template`);
    };
    const prefix = `email.templates.${name}`;
    const subject = read(`${prefix}.subject`);
    const text = read(`${prefix}.text`);
    const html = read(`${prefix}.html`);
    if (read(`${prefix}.html-file`)) {
      problems.push(`${prefix}.html-file needs unobase backend-config to embed the file`);
    }
    if (!subject && !text && !html) continue;
    if (subject && !isSubject(subject.replace(TEXT, 'x'))) {
      problems.push(`${prefix}.subject must be a single line of 1 to 998 characters without template variables`);
    }
    if (text) check(`${prefix}.text`, text, true);
    if (html) check(`${prefix}.html`, html, true);

    const used = new Map<string, string>();
    for (const [field, value] of Object.entries({ html, text, subject })) {
      for (const [, key] of value.matchAll(TEXT)) used.set(key!, field);
    }
    if (used.size > 0) {
      if (!subject) problems.push(`${prefix}.subject is required with {{ t.… }}: the built-in one is in English`);
      if (!text) problems.push(`${prefix}.text is required with {{ t.… }}: the built-in one is in English`);
      const long = locales.filter((locale) => !isShort(subject.replace(TEXT, (_, key: string) => complete[locale]![name]?.[key] ?? '')));
      if (long.length > 0) problems.push(`${prefix}.subject has more than 998 characters with its texts in ${long.join(', ')}`);
    }
    for (const [key, field] of used) {
      const nowhere = locales.every((locale) => translations[locale]![name]?.[key] === undefined);
      if (locales.length === 0) problems.push(`${prefix}.${field}: {{ t.${key} }} needs a translations/ folder, one file per locale`);
      for (const locale of locales) {
        const where = `translations/${locale}.json: ${name}.${key}`;
        const value = translations[locale]![name]?.[key];
        if (value === undefined) {
          // In another file, or its language's: readTranslations() told it.
          if (nowhere && !parentLocale(locale, locales)) problems.push(`${where} is missing (${prefix}.${field})`);
        } else if (field === 'subject' && !isSubject(value)) {
          problems.push(`${where} must be one line of 1 to 998 characters, without variables: it is in the subject`);
        } else {
          check(where, value, false);
        }
      }
    }
    templates[name as keyof EmailTemplates] = {
      ...(subject && { subject }),
      ...(text && { text }),
      ...(html && { html }),
    };
  }
  return templates;
}
