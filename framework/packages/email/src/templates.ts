import type { UnobaseConfig } from '@unobase/core';
import { closestLocale, EMAIL_PLACEHOLDER, type EmailTemplates } from '@unobase/core/internal';

import type { EmailMessage } from './mailer.ts';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** What an email is written from: the templates, and the texts in each locale. */
export type EmailTexts = Pick<UnobaseConfig, 'email' | 'defaultLocale' | 'translations'>;

/** SQL hook results and ub.send_email's emails have no template data. Never interpolate the queued default or a substitution twice. */
export function renderAuthEmail(message: EmailMessage, auth: unknown, config: EmailTexts): EmailMessage {
  const { kind, link, locale, ...others } = (auth ?? {}) as Record<string, unknown>;
  const templates = config.email.templates ?? {};
  if (typeof kind !== 'string' || typeof link !== 'string') return message;
  const name = kind.replaceAll('_', '-');
  if (!Object.hasOwn(templates, name)) return message;
  const template = templates[name as keyof EmailTemplates]!;
  const locales = Object.keys(config.translations);
  const written =
    (typeof locale === 'string' && closestLocale(locale, locales)) || closestLocale(config.defaultLocale, locales) || '';
  const texts = config.translations[written]?.[name] ?? {};
  const values: Record<string, unknown> = { ...others, to: message.to, link, locale: written };
  const render = (source: string, html: boolean): string =>
    source.replace(EMAIL_PLACEHOLDER, (_, key: string) => {
      const value = key.startsWith('t.') ? render(texts[key.slice(2)]!, false) : values[key];
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new Error(`Missing template variable "${key}" for email.templates.${name}`);
      }
      return html ? escapeHtml(String(value)) : String(value);
    });
  return {
    ...message,
    subject: template.subject ? render(template.subject, false) : message.subject,
    text: template.text ? render(template.text, false) : message.text,
    ...(template.html && { html: render(template.html, true) }),
  };
}
