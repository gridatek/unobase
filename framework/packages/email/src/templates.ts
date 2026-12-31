import { type EmailTexts, writeBuiltInEmail, writeCustomEmail } from '@unobase/core/internal';

import type { EmailMessage } from './mailer.ts';

/** One of Unobase's emails, with what the project changes in it. SQL hook results and ub.send_email's emails have no template data. */
export function renderBuiltInEmail(message: EmailMessage, auth: unknown, config: EmailTexts): EmailMessage {
  const { kind, link, locale, app, ...others } = (auth ?? {}) as Record<string, unknown>;
  if (typeof kind !== 'string' || typeof link !== 'string') return message;
  return { ...message, ...writeBuiltInEmail(config, kind.replaceAll('_', '-'), { ...others, to: message.to, link }, locale, app) };
}

/** The builder's own email that `ub.send_template()` asked for. */
export function renderCustomEmail(payload: unknown, config: EmailTexts): EmailMessage {
  const { to, template, values, locale } = payload as { to: string; template: string; values?: Record<string, unknown>; locale?: string };
  return { to, ...writeCustomEmail(config, to, template, values ?? {}, locale) };
}
