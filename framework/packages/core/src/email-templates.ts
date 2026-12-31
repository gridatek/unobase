/**
 * A project's emails (docs/features/email.md): a template each, `email.templates.<name>`. Unobase's own, which have a
 * built-in text, and the builder's, sent with `ub.send_template()`. What a user asks for from an app may differ there.
 */
import { namesUnder } from './names.ts';
import type { Env } from './settings.ts';
import { completeTranslations, parentLocale, type Translations, writtenLocale } from './translations.ts';

/** Unobase's own. The YAML names match the email kinds of ub.send_auth_email with dashes in place of underscores. */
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

type AuthEmail = keyof typeof AUTH_EMAIL_VARIABLES;

/** Of them, what a user asks for: the app they ask from may have its own. The others are notices, the same for every app. */
export const ASKED_EMAILS = ['verification', 'password-reset', 'email-login', 'account-exists', 'email-change'] as const satisfies readonly AuthEmail[];

export interface EmailTemplate {
  subject?: string;
  text?: string;
  html?: string;
}

/** By name. */
export type EmailTemplates = Readonly<Record<string, EmailTemplate>>;

export interface ProjectEmails {
  templates: EmailTemplates;
  /** What an app has for itself, by its name, completed with the ones above. */
  apps: Readonly<Record<string, EmailTemplates>>;
}

/** `{{ link }}`, a variable, or `{{ t.title }}`, the email's text of that name in the user's locale. */
const EMAIL_PLACEHOLDER = /\{\{\s*(t\.[\w-]+|\w+)\s*\}\}/g;

const TEXT = /\{\{\s*t\.([\w-]+)\s*\}\}/g;
const isShort = (value: string): boolean => [...value].length <= 998;
const isSubject = (value: string): boolean =>
  value.trim() !== '' && !/[\r\n]/.test(value) && isShort(value) && !value.includes('{{');

export const isAuthEmail = (name: string): name is AuthEmail => Object.hasOwn(AUTH_EMAIL_VARIABLES, name);

/**
 * Check the templates before the worker takes its first job, and that each locale has their texts. Omitted parts keep the
 * queued defaults.
 *
 * @param apps where an app's own are: `frontends.<name>` in the backend's settings, `apps.<name>` in unobase.yaml's
 */
export function readEmailTemplates(
  settings: Env,
  problems: string[],
  translations: Translations = {},
  apps: 'frontends' | 'apps' = 'frontends',
): ProjectEmails {
  const locales = Object.keys(translations);
  const complete = completeTranslations(translations);

  /** The template at `prefix`, with what `base` has and it doesn't. Undefined: it has nothing. */
  const read = (prefix: string, name: string, base: EmailTemplate = {}): EmailTemplate | undefined => {
    const own = isAuthEmail(name) ? undefined : name;
    // The builder's own may use any value: it is there or not when the email is sent.
    const variables: readonly string[] | undefined = isAuthEmail(name)
      ? [...AUTH_EMAIL_VARIABLES[name], ...(locales.length > 0 ? ['locale'] : [])]
      : undefined;
    /** `source`'s variables are known and its braces closed; `{{ t.… }}` only in a template. */
    const check = (where: string, source: string, texts: boolean) => {
      const literal = source.replace(EMAIL_PLACEHOLDER, (_, key: string) => {
        const known = key.startsWith('t.') ? texts : (variables?.includes(key) ?? true);
        if (!known) problems.push(`${where}: unknown variable "${key}"`);
        return '';
      });
      if (!source.trim() || literal.includes('{{')) problems.push(`${where}: invalid email template`);
    };
    /** A subject is one line. The builder's own may have values in it, checked once they are known. */
    const oneLine = (value: string) => isSubject(own ? value.replace(EMAIL_PLACEHOLDER, 'x') : value);

    const subject = settings[`${prefix}.subject`] || '';
    const text = settings[`${prefix}.text`] || '';
    const html = settings[`${prefix}.html`] || '';
    if (settings[`${prefix}.html-file`]) {
      problems.push(`${prefix}.html-file needs unobase backend-config to embed the file`);
    }
    if (!subject && !text && !html) return undefined;
    if (subject && !oneLine(subject.replace(TEXT, 'x'))) {
      problems.push(`${prefix}.subject must be a single line of 1 to 998 characters${own ? '' : ' without template variables'}`);
    }
    if (text) check(`${prefix}.text`, text, true);
    if (html) check(`${prefix}.html`, html, true);
    const template: EmailTemplate = { ...base, ...(subject && { subject }), ...(text && { text }), ...(html && { html }) };

    const used = new Map<string, string>();
    for (const [field, value] of Object.entries({ html, text, subject })) {
      for (const [, key] of value.matchAll(TEXT)) used.set(key!, field);
    }
    for (const field of ['subject', 'text'] as const) {
      if (template[field]) continue;
      if (own) {
        const builtIn = Object.keys(AUTH_EMAIL_VARIABLES).join(', ');
        problems.push(`${prefix}.${field} is required: only Unobase's own emails have a built-in one (${builtIn})`);
      } else if (used.size > 0) {
        problems.push(`${prefix}.${field} is required with {{ t.… }}: the built-in one is in English`);
      }
    }
    if (used.size > 0) {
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
        } else if (field === 'subject' && !oneLine(value)) {
          problems.push(`${where} must be one line of 1 to 998 characters${own ? '' : ', without variables'}: it is in the subject`);
        } else {
          check(where, value, false);
        }
      }
    }
    return template;
  };

  const templates: Record<string, EmailTemplate> = {};
  for (const name of namesUnder(settings, 'email.templates')) {
    const template = read(`email.templates.${name}`, name);
    if (template) templates[name] = template;
  }
  const ofApps: Record<string, Record<string, EmailTemplate>> = {};
  for (const app of namesUnder(settings, apps)) {
    for (const name of namesUnder(settings, `${apps}.${app}.email.templates`)) {
      const template = read(`${apps}.${app}.email.templates.${name}`, name, templates[name]);
      if (template) (ofApps[app] ??= {})[name] = template;
    }
  }
  return { templates, apps: ofApps };
}

/** What an email is written from: the templates, and the texts in each locale. */
export interface EmailTexts {
  email: { templates?: EmailTemplates; apps?: ProjectEmails['apps'] };
  defaultLocale: string;
  translations: Translations;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** A template with its values and its texts in this locale. A value is never read as a template. */
function writeTemplate(
  config: EmailTexts,
  name: string,
  template: EmailTemplate,
  values: Readonly<Record<string, unknown>>,
  locale: unknown,
): EmailTemplate {
  const written = writtenLocale(config, locale);
  const texts = config.translations[written]?.[name] ?? {};
  const given: Record<string, unknown> = { ...values, ...(written && { locale: written }) };
  const render = (source: string, html: boolean): string =>
    source.replace(EMAIL_PLACEHOLDER, (_, key: string) => {
      const value = key.startsWith('t.') ? render(texts[key.slice(2)]!, false) : Object.hasOwn(given, key) ? given[key] : undefined;
      if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${name} needs "${key}", a text or a number`);
      return html ? escapeHtml(String(value)) : String(value);
    });
  return {
    ...(template.subject && { subject: render(template.subject, false) }),
    ...(template.text && { text: render(template.text, false) }),
    ...(template.html && { html: render(template.html, true) }),
  };
}

/**
 * What the project changes in one of Unobase's emails, for the app that asked for it (null: none did). The rest keeps the
 * built-in text.
 */
export function writeAuthEmail(
  config: EmailTexts,
  name: string,
  values: Readonly<Record<string, unknown>>,
  locale: unknown,
  app: unknown,
): EmailTemplate {
  const { templates = {}, apps = {} } = config.email;
  const ofApp = typeof app === 'string' && Object.hasOwn(apps, app) ? apps[app]! : {};
  const from = Object.hasOwn(ofApp, name) ? ofApp : templates;
  return Object.hasOwn(from, name) ? writeTemplate(config, name, from[name]!, values, locale) : {};
}

/** The builder's own email of this name (`ub.send_template()`), to this address: the finished message, or an error that says what is wrong. */
export function writeOwnEmail(
  config: EmailTexts,
  to: string,
  name: string,
  values: Readonly<Record<string, unknown>>,
  locale: unknown,
): { subject: string; text: string; html?: string } {
  if (isAuthEmail(name)) throw new Error(`${name} is one of Unobase's own emails: it sends it itself`);
  const { templates = {} } = config.email;
  if (!Object.hasOwn(templates, name)) {
    const names = Object.keys(templates).filter((each) => !isAuthEmail(each));
    throw new Error(`no "${name}" in email.templates (${names.join(', ') || 'none of your own'})`);
  }
  const { subject = '', text = '', html } = writeTemplate(config, name, templates[name]!, { ...values, to }, locale);
  // A value may have a line break, which could add a header.
  if (subject.trim() === '' || /[\r\n]/.test(subject) || !isShort(subject)) {
    throw new Error(`${name}: its subject must be one line of 1 to 998 characters`);
  }
  return { subject, text, ...(html && { html }) };
}
