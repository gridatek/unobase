/**
 * A project's emails (docs/features/email.md), a template each. Two kinds, apart as their rules differ: Unobase's,
 * `email.built-in.<name>`, with known names and variables and a default text, where an app may have its version of what its
 * users ask for; the builder's, `email.custom.<name>`, sent with `ub.send_template()`, whose names and values are theirs.
 */
import type { UnobaseConfig } from './config.ts';
import { frontendNamed } from './frontends.ts';
import { namesUnder } from './names.ts';
import type { Env } from './settings.ts';
import { completeTranslations, parentLocale, type Translations, writtenLocale } from './translations.ts';

/** Unobase's, with their variables. The YAML names match the email kinds of ub.send_auth_email with dashes in place of underscores. */
export const BUILT_IN_EMAILS = {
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

export type BuiltInEmail = keyof typeof BUILT_IN_EMAILS;

/** What every email has besides: `appUrl` is the address of the app it opens, the one the user asked from for {@link ASKED_EMAILS}. */
export const GIVEN = ['to', 'appUrl'] as const;

/** Of them, what a user asks for: the app they ask from may have its own. The others are notices, the same for every app. */
export const ASKED_EMAILS = ['verification', 'password-reset', 'email-login', 'account-exists', 'email-change'] as const satisfies readonly BuiltInEmail[];

export interface EmailTemplate {
  subject?: string;
  text?: string;
  html?: string;
}

/** By name. */
export type EmailTemplates = Readonly<Record<string, EmailTemplate>>;

/** One of the builder's: complete, there is no default text. */
export interface CustomTemplate extends EmailTemplate {
  /** The frontend that it opens, by its name: `{{ appUrl }}` is its address. Undefined: the main one. */
  app?: string;
  subject: string;
  text: string;
  /** The values it is sent with: those of the template, and of its texts in every locale. */
  values: readonly string[];
  /** Of them, those of the subject: one line each. */
  subjectValues: readonly string[];
}

export interface ProjectEmails {
  /** `email.built-in`: what the project changes in Unobase's. */
  builtIn: EmailTemplates;
  /** What an app has of these for itself, by its name, completed with the ones above. */
  apps: Readonly<Record<string, EmailTemplates>>;
  /** `email.custom`: the builder's. */
  custom: Readonly<Record<string, CustomTemplate>>;
}

/** `{{ link }}`, a variable, or `{{ t.title }}`, the email's text of that name in the user's locale. */
const EMAIL_PLACEHOLDER = /\{\{\s*(t\.[\w-]+|\w+)\s*\}\}/g;

const TEXT = /\{\{\s*t\.([\w-]+)\s*\}\}/g;
const isShort = (value: string): boolean => [...value].length <= 998;
const isLine = (value: string): boolean => value.trim() !== '' && !/[\r\n]/.test(value) && !value.includes('{{');

/**
 * Check the templates before the worker takes its first job, and that each locale has their texts. Omitted parts keep the
 * queued defaults.
 *
 * @param apps where an app's own are: `frontends.<name>` in the backend's settings, `apps.<name>` in unobase.yaml's
 * @param frontends their names. None: one server for the pages and the API, which is the only app and has no name here.
 */
export function readEmailTemplates(
  settings: Env,
  problems: string[],
  translations: Translations = {},
  apps: 'frontends' | 'apps' = 'frontends',
  frontends: readonly string[] = namesUnder(settings, 'frontends'),
): ProjectEmails {
  const locales = Object.keys(translations);
  const complete = completeTranslations(translations);

  /** Unobase gives them to every email. */
  const given: readonly string[] = [...GIVEN, ...(locales.length > 0 ? ['locale'] : [])];

  /**
   * The template at `prefix`, with what `base` has and it doesn't. Undefined: it has nothing.
   *
   * @param name its email: where `emails/translations/` has its texts, an app's version of it too
   * @param variables those of one of Unobase's. Undefined: the builder's own, with any value.
   */
  const read = (prefix: string, name: string, variables?: readonly string[], base: EmailTemplate = {}): EmailTemplate | undefined => {
    const own = variables === undefined;
    /** `source`'s variables are known and its braces closed; `{{ t.… }}` only in a template. */
    const check = (where: string, source: string, texts: boolean) => {
      const literal = source.replace(EMAIL_PLACEHOLDER, (_, key: string) => {
        const known = key.startsWith('t.') ? texts : (own || variables.includes(key) || given.includes(key));
        if (!known) problems.push(`${where}: unknown variable "${key}"`);
        return '';
      });
      if (!source.trim() || literal.includes('{{')) problems.push(`${where}: invalid email template`);
    };
    /** A subject is one line. The builder's own may have values in it, checked once they are known. */
    const oneLine = (value: string) => isLine(own ? value.replace(EMAIL_PLACEHOLDER, 'x') : value);
    /** Its length: until the values are known, only what is too long without them. */
    const fits = (value: string) => isShort(own ? value.replace(EMAIL_PLACEHOLDER, '') : value);

    const subject = settings[`${prefix}.subject`] || '';
    const text = settings[`${prefix}.text`] || '';
    const html = settings[`${prefix}.html`] || '';
    if (settings[`${prefix}.html-file`]) {
      problems.push(`${prefix}.html-file needs unobase backend-config to embed the file`);
    }
    if (!subject && !text && !html && !(own && settings[`${prefix}.app`])) return undefined;
    // Its texts are measured below, in each locale: here, what is around them.
    if (subject && !(oneLine(subject.replace(TEXT, 'x')) && fits(subject.replace(TEXT, '')))) {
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
        problems.push(`${prefix}.${field} is required: only the built-in emails, in email.built-in, have a default one`);
      } else if (used.size > 0) {
        problems.push(`${prefix}.${field} is required with {{ t.… }}: the default one is in English`);
      }
    }
    if (used.size > 0) {
      const long = locales.filter((locale) => !fits(subject.replace(TEXT, (_, key: string) => complete[locale]![name]?.[key] ?? '')));
      if (long.length > 0) problems.push(`${prefix}.subject has more than 998 characters with its texts in ${long.join(', ')}`);
    }
    for (const [key, field] of used) {
      const nowhere = locales.every((locale) => translations[locale]![name]?.[key] === undefined);
      if (locales.length === 0) problems.push(`${prefix}.${field}: {{ t.${key} }} needs an emails/translations/ folder, one file per locale`);
      for (const locale of locales) {
        const where = `emails/translations/${locale}.json: ${name}.${key}`;
        const value = translations[locale]![name]?.[key];
        if (value === undefined) {
          // In another file, or its language's: readTranslations() told it.
          if (nowhere && !parentLocale(locale, locales)) problems.push(`${where} is missing (${prefix}.${field})`);
        } else if (field === 'subject' && !(oneLine(value) && fits(value))) {
          problems.push(`${where} must be one line of 1 to 998 characters${own ? '' : ', without variables'}: it is in the subject`);
        } else {
          check(where, value, false);
        }
      }
    }
    return template;
  };

  const builtIn: Record<string, EmailTemplate> = {};
  for (const [name, variables] of Object.entries(BUILT_IN_EMAILS)) {
    const template = read(`email.built-in.${name}`, `email.built-in.${name}`, variables);
    if (template) builtIn[name] = template;
  }
  const custom: Record<string, CustomTemplate> = {};
  for (const name of namesUnder(settings, 'email.custom')) {
    const email = `email.custom.${name}`;
    const template = read(email, email);
    if (!template) continue;
    const app = settings[`${email}.app`];
    // In unobase.yaml, it may be a variable: the backend checks it, once it has its value.
    if (app && !app.includes('${') && !frontends.includes(app)) {
      problems.push(`${email}.app must be one of the frontends (${frontends.join(', ') || 'none'}), got: ${app}`);
    }
    /** The values of these parts of it, and of their texts in every locale. */
    const valuesOf = (source: string): string[] => {
      const texts = [...source.matchAll(TEXT)].flatMap(([, key]) => locales.map((locale) => complete[locale]![email]?.[key!] ?? ''));
      const used = [source, ...texts].flatMap((each) => [...each.matchAll(EMAIL_PLACEHOLDER)].map(([, key]) => key!));
      return [...new Set(used)].filter((key) => !key.startsWith('t.') && !given.includes(key));
    };
    const { subject = '', text = '', html = '' } = template;
    custom[name] = { ...template, ...(app && { app }), subject, text, values: valuesOf(subject + text + html), subjectValues: valuesOf(subject) };
  }
  const ofApps: Record<string, Record<string, EmailTemplate>> = {};
  for (const app of namesUnder(settings, apps)) {
    const own: Record<string, EmailTemplate> = {};
    for (const name of ASKED_EMAILS) {
      const template = read(`${apps}.${app}.email.built-in.${name}`, `email.built-in.${name}`, BUILT_IN_EMAILS[name], builtIn[name]);
      if (template) own[name] = template;
    }
    if (Object.keys(own).length > 0) ofApps[app] = own;
  }
  return { builtIn, apps: ofApps, custom };
}

/** What an email is written from: the templates, the texts in each locale, and the apps' addresses. */
export interface EmailTexts extends Pick<UnobaseConfig, 'frontends' | 'mainFrontend' | 'appUrl'> {
  email: ProjectEmails;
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

type Values = Readonly<Record<string, unknown>>;
type CustomMessage = EmailTemplate & { subject: string; text: string };

/** The address of the app of this name, or the main one's: without a name, and for one gone since the email was asked. */
const addressOf = (config: EmailTexts, app?: unknown): string =>
  ((typeof app === 'string' && frontendNamed(config, app)) || frontendNamed(config)!).url;

/**
 * A template with its values and its texts in this locale. A value is never read as a template.
 *
 * @param name its email, by its key in unobase.yaml: `email.built-in.verification`
 */
function writeTemplate(config: EmailTexts, name: string, template: EmailTemplate, values: Values, locale: unknown): EmailTemplate {
  const written = writtenLocale(config, locale);
  const texts = config.translations[written]?.[name] ?? {};
  const given: Record<string, unknown> = { ...values, ...(written && { locale: written }) };
  const render = (source: string, html: boolean): string =>
    source.replace(EMAIL_PLACEHOLDER, (_, key: string) => {
      const value = key.startsWith('t.') ? render(texts[key.slice(2)]!, false) : given[key];
      if (value === undefined || value === null) throw new Error(`${name} needs "${key}"`);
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
 * default text.
 */
export function writeBuiltInEmail(config: EmailTexts, name: string, values: Values, locale: unknown, app: unknown): EmailTemplate {
  const { builtIn, apps } = config.email;
  const ofApp = typeof app === 'string' && Object.hasOwn(apps, app) ? apps[app]! : {};
  const from = Object.hasOwn(ofApp, name) ? ofApp : builtIn;
  if (!Object.hasOwn(from, name)) return {};
  return writeTemplate(config, `email.built-in.${name}`, from[name]!, { ...values, appUrl: addressOf(config, app) }, locale);
}

/**
 * The builder's own email of this name (`ub.send_template()`), if it can be written with these values, whoever reads it: an
 * error names what is wrong. `ub.sendTemplate()` asks before the job is there; the job asks too, as SQL doesn't know the
 * templates.
 */
export function checkCustomEmail(config: EmailTexts, name: string, values: Values): CustomTemplate {
  const { custom } = config.email;
  if (!Object.hasOwn(custom, name)) {
    throw new Error(`no "${name}" in email.custom (${Object.keys(custom).join(', ') || 'none'})`);
  }
  const template = custom[name]!;
  for (const key of template.values) {
    const value = Object.hasOwn(values, key) ? values[key] : undefined;
    if (typeof value !== 'string' && !Number.isFinite(value)) throw new Error(`${name} needs "${key}", a text or a number`);
    // A line break could add a header.
    if (template.subjectValues.includes(key) && /[\r\n]/.test(String(value))) {
      throw new Error(`${name} needs "${key}" on one line: it is in the subject`);
    }
  }
  return template;
}

/** It, to this address: the finished message. */
export function writeCustomEmail(config: EmailTexts, to: string, name: string, values: Values, locale: unknown): CustomMessage {
  const template = checkCustomEmail(config, name, values);
  const message = writeTemplate(config, `email.custom.${name}`, template, { ...values, to, appUrl: addressOf(config, template.app) }, locale) as CustomMessage;
  if (message.subject.trim() === '' || !isShort(message.subject)) throw new Error(`${name}: its subject must have 1 to 998 characters`);
  return message;
}
