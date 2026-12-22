import { EMAIL_PLACEHOLDER, type EmailTemplates } from '@unobase/core/internal';

import type { EmailMessage } from './mailer.ts';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** SQL hook results and ub.send_email's emails have no template data. Never interpolate the queued default or a substitution twice. */
export function renderAuthEmail(message: EmailMessage, auth: unknown, templates: EmailTemplates): EmailMessage {
  const { kind, link, code, passkeyName, codesLeft } = (auth ?? {}) as Record<string, unknown>;
  if (typeof kind !== 'string' || typeof link !== 'string') return message;
  const name = kind.replaceAll('_', '-');
  if (!Object.hasOwn(templates, name)) return message;
  const template = templates[name as keyof EmailTemplates]!;
  const values: Record<string, unknown> = { to: message.to, link, code, passkeyName, codesLeft };
  const render = (source: string, html: boolean) =>
    source.replace(EMAIL_PLACEHOLDER, (_, key: string) => {
      const value = values[key];
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new Error(`Missing template variable "${key}" for email.templates.${name}`);
      }
      return html ? escapeHtml(String(value)) : String(value);
    });
  return {
    ...message,
    subject: template.subject ?? message.subject,
    text: template.text ? render(template.text, false) : message.text,
    ...(template.html && { html: render(template.html, true) }),
  };
}
