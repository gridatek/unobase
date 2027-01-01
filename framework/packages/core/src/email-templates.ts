/**
 * A project's emails (docs/features/email.md), a template each. Two kinds, apart as their rules differ: Unobase's,
 * `email.built-in.<name>`, with known names and variables and a default text, where an app may use one of the builder's for
 * what its users ask for; the builder's, `email.custom.<name>`, sent with `ub.send_template()`, whose names and values are theirs.
 */
import type { UnobaseConfig } from './config.ts';
import { frontendNamed } from './frontends.ts';
import { namesUnder } from './names.ts';
import type { Env } from './settings.ts';
import { completeTranslations, parentLocale, type Translations, writtenLocale } from './translations.ts';

/** What the names of Unobase's start with, and the builder's don't: each says whose it is. */
const OURS = 'ub-';

/** A name for one of the builder's. */
export const CUSTOM_EMAIL_NAME = new RegExp(`^(?!${OURS})[a-z][a-z0-9-]*$`);

/** Unobase's, with their variables. Each is a kind of ub.send_auth_email, with dashes in place of underscores: `password_reset`. */
export const BUILT_IN_EMAILS = {
  'ub-verification': ['to', 'link'],
  'ub-password-reset': ['to', 'link'],
  'ub-email-login': ['to', 'link', 'code'],
  'ub-passkey-added': ['to', 'link', 'passkeyName'],
  'ub-provider-linked': ['to', 'link', 'providerName'],
  'ub-two-factor-enabled': ['to', 'link'],
  'ub-two-factor-disabled': ['to', 'link'],
  'ub-recovery-code-used': ['to', 'link', 'codesLeft'],
  'ub-account-exists': ['to', 'link'],
  'ub-password-changed': ['to', 'link'],
  'ub-email-change': ['to', 'link', 'newEmail'],
  'ub-account-deleted': ['to', 'link'],
} as const;

export type BuiltInEmail = keyof typeof BUILT_IN_EMAILS;

/** What every email has besides: `appUrl` is the address of the app it opens, the one the user asked from for {@link ASKED_EMAILS}. */
export const GIVEN = ['to', 'appUrl'] as const;

/** Of them, what a user asks for: the app they ask from may use one of the builder's instead. The others are notices, the same for every app. */
export const ASKED_EMAILS = ['ub-verification', 'ub-password-reset', 'ub-email-login', 'ub-account-exists', 'ub-email-change'] as const satisfies readonly BuiltInEmail[];

export interface EmailTemplate {
  subject?: string;
  text?: string;
  html?: string;
}

/** By name. */
export type EmailTemplates = Readonly<Record<string, EmailTemplate>>;

/** One of the builder's: complete, there is no default text. */
export interface CustomTemplate extends EmailTemplate {
  /** The one of Unobase's that it replaces, for the apps that use it. Undefined: a new email, which the builder's code sends. */
  overrides?: string;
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
  /** The emails that an app uses in place of Unobase's, by the app's name: Unobase's name, then the one in `custom`. */
  apps: Readonly<Record<string, Readonly<Record<string, string>>>>;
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
 * @param apps where an app says those it uses: `frontends.<name>` in the backend's settings, `apps.<name>` in unobase.yaml's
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

  /** In unobase.yaml, a name may be a variable: the backend checks it, once it has its value. */
  const isLater = (name: string): boolean => apps === 'apps' && name.includes('${');

  /**
   * The template at `prefix`, where `emails/translations/` has its texts too. Undefined: it has nothing.
   *
   * @param variables those of one of Unobase's. Undefined: the builder's own, with any value.
   */
  const read = (prefix: string, variables?: readonly string[]): EmailTemplate | undefined => {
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
    if (!subject && !text && !html && !(own && (settings[`${prefix}.app`] || settings[`${prefix}.overrides`]))) return undefined;
    // Its texts are measured below, in each locale: here, what is around them.
    if (subject && !(oneLine(subject.replace(TEXT, 'x')) && fits(subject.replace(TEXT, '')))) {
      problems.push(`${prefix}.subject must be a single line of 1 to 998 characters${own ? '' : ' without template variables'}`);
    }
    if (text) check(`${prefix}.text`, text, true);
    if (html) check(`${prefix}.html`, html, true);
    const template: EmailTemplate = { ...(subject && { subject }), ...(text && { text }), ...(html && { html }) };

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
      const long = locales.filter((locale) => !fits(subject.replace(TEXT, (_, key: string) => complete[locale]![prefix]?.[key] ?? '')));
      if (long.length > 0) problems.push(`${prefix}.subject has more than 998 characters with its texts in ${long.join(', ')}`);
    }
    for (const [key, field] of used) {
      const nowhere = locales.every((locale) => translations[locale]![prefix]?.[key] === undefined);
      if (locales.length === 0) problems.push(`${prefix}.${field}: {{ t.${key} }} needs an emails/translations/ folder, one file per locale`);
      for (const locale of locales) {
        const where = `emails/translations/${locale}.json: ${prefix}.${key}`;
        const value = translations[locale]![prefix]?.[key];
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
    const template = read(`email.built-in.${name}`, variables);
    if (template) builtIn[name] = template;
  }
  const custom: Record<string, CustomTemplate> = {};
  for (const name of namesUnder(settings, 'email.custom')) {
    const email = `email.custom.${name}`;
    if (name.startsWith(OURS)) problems.push(`${email}: a name of yours doesn't start with ${OURS}: Unobase's do, in email.built-in`);
    const template = read(email);
    if (!template) continue;
    const app = settings[`${email}.app`];
    if (app && !isLater(app) && !frontends.includes(app)) {
      problems.push(`${email}.app must be one of the frontends (${frontends.join(', ') || 'none'}), got: ${app}`);
    }
    /** The values of these parts of it, and of their texts in every locale. */
    const valuesOf = (source: string): string[] => {
      const texts = [...source.matchAll(TEXT)].flatMap(([, key]) => locales.map((locale) => complete[locale]![email]?.[key!] ?? ''));
      const used = [source, ...texts].flatMap((each) => [...each.matchAll(EMAIL_PLACEHOLDER)].map(([, key]) => key!));
      return [...new Set(used)].filter((key) => !key.startsWith('t.') && !given.includes(key));
    };
    const { subject = '', text = '', html = '' } = template;
    const values = valuesOf(subject + text + html);
    const overrides = settings[`${email}.overrides`];
    custom[name] = { ...template, ...(overrides && { overrides }), ...(app && { app }), subject, text, values, subjectValues: valuesOf(subject) };
    if (!overrides) continue;
    if (app) problems.push(`${email}.app: not with overrides, it opens the app that asks`);
    if (isLater(overrides)) continue;
    const overridden = ASKED_EMAILS.find((each) => each === overrides);
    if (!overridden) {
      problems.push(`${email}.overrides must be one of ${ASKED_EMAILS.join(', ')}, got: ${overrides}`);
      continue;
    }
    const has: readonly string[] = [...new Set([...BUILT_IN_EMAILS[overridden], ...GIVEN])];
    for (const value of values.filter((one) => !has.includes(one))) {
      problems.push(`${email} needs "${value}", which ${overrides} doesn't have (${has.join(', ')})`);
    }
  }
  const ofApps: Record<string, Record<string, string>> = {};
  for (const app of namesUnder(settings, apps)) {
    const used: Record<string, string> = {};
    for (const email of ASKED_EMAILS) {
      const key = `${apps}.${app}.emails.${email}`;
      const name = settings[key];
      if (!name) continue;
      used[email] = name;
      if (isLater(name)) continue;
      if (!Object.hasOwn(custom, name)) {
        problems.push(`${key}: no "${name}" in email.custom (${Object.keys(custom).join(', ') || 'none'})`);
        continue;
      }
      const { overrides } = custom[name]!;
      if (overrides !== email && !(overrides && isLater(overrides))) {
        problems.push(`${key}: email.custom.${name} must have overrides: ${email}${overrides ? `, got: ${overrides}` : ''}`);
      }
    }
    if (Object.keys(used).length > 0) ofApps[app] = used;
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
 * @param name its email, by its key in unobase.yaml: `email.built-in.ub-verification`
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
 * What the project changes in one of Unobase's emails, where the rest keeps the default text; or the builder's own email
 * that the app that asked for it uses in its place (null: no app did).
 *
 * @param kind as in SQL: `password_reset`
 */
export function writeBuiltInEmail(config: EmailTexts, to: string, kind: string, values: Values, locale: unknown, app: unknown): EmailTemplate {
  const name = OURS + kind.replaceAll('_', '-');
  const { builtIn, apps } = config.email;
  const used = typeof app === 'string' && Object.hasOwn(apps, app) ? apps[app]! : {};
  if (Object.hasOwn(used, name)) {
    const own = used[name]!;
    checkValues(own, config.email.custom[own]!, values);
    return writeOwnEmail(config, to, own, values, locale, app);
  }
  if (!Object.hasOwn(builtIn, name)) return {};
  return writeTemplate(config, `email.built-in.${name}`, builtIn[name]!, { ...values, to, appUrl: addressOf(config, app) }, locale);
}

/**
 * The builder's new email of this name (`ub.send_template()`), if it can be written with these values, whoever reads it: an
 * error names what is wrong. `ub.sendTemplate()` asks before the job is there; the job asks too, as SQL doesn't know the
 * templates.
 */
export function checkCustomEmail(config: EmailTexts, name: string, values: Values): void {
  const { custom } = config.email;
  if (!Object.hasOwn(custom, name)) {
    const sent = Object.keys(custom).filter((each) => !custom[each]!.overrides);
    throw new Error(`no "${name}" in email.custom (${sent.join(', ') || 'none'})`);
  }
  const template = custom[name]!;
  if (template.overrides) {
    throw new Error(`"${name}" overrides ${template.overrides}: Unobase sends it, when a user asks from an app that uses it`);
  }
  checkValues(name, template, values);
}

function checkValues(name: string, template: CustomTemplate, values: Values): void {
  for (const key of template.values) {
    const value = Object.hasOwn(values, key) ? values[key] : undefined;
    if (typeof value !== 'string' && !Number.isFinite(value)) throw new Error(`${name} needs "${key}", a text or a number`);
    // A line break could add a header.
    if (template.subjectValues.includes(key) && /[\r\n]/.test(String(value))) {
      throw new Error(`${name} needs "${key}" on one line: it is in the subject`);
    }
  }
}

/** It, to this address: the finished message. */
export function writeCustomEmail(config: EmailTexts, to: string, name: string, values: Values, locale: unknown): CustomMessage {
  checkCustomEmail(config, name, values);
  return writeOwnEmail(config, to, name, values, locale, config.email.custom[name]!.app);
}

/** One of `email.custom`, new or an override, which opens this app. */
function writeOwnEmail(config: EmailTexts, to: string, name: string, values: Values, locale: unknown, app: unknown): CustomMessage {
  const template = config.email.custom[name]!;
  const message = writeTemplate(config, `email.custom.${name}`, template, { ...values, to, appUrl: addressOf(config, app) }, locale) as CustomMessage;
  if (message.subject.trim() === '' || !isShort(message.subject)) throw new Error(`${name}: its subject must have 1 to 998 characters`);
  return message;
}
