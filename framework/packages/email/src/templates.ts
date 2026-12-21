import { ConfigError } from '@unobase/core';
import { checkOptions } from '@unobase/core/internal';

import type { EmailMessage } from './mailer.ts';

type Content = Omit<EmailMessage, 'to'>;
type Template<Extra = unknown> = (data: { to: string; link: string } & Extra) => Content | Promise<Content>;

/** Override any of the built-in authentication emails. Unspecified templates keep the queued message. */
export interface AuthEmailTemplates {
  /** Confirmation link sent after signup or a verification request. */
  verification?: Template;
  passwordReset?: Template;
  /** One-time login link and its code, including leading zeros. */
  emailLogin?: Template<{ code: string }>;
  /** Escape the user-supplied passkey name before inserting it into HTML. */
  passkeyAdded?: Template<{ passkeyName: string }>;
  twoFactorEnabled?: Template;
  twoFactorDisabled?: Template;
  recoveryCodeUsed?: Template<{ codesLeft: number }>;
}

export function checkTemplates(templates: AuthEmailTemplates): void {
  if (typeof templates !== 'object' || templates === null || Array.isArray(templates)) {
    throw new ConfigError(['email.templates must be an object keyed by template name']);
  }
  checkOptions('email.templates', templates, {
    verification: true,
    passwordReset: true,
    emailLogin: true,
    passkeyAdded: true,
    twoFactorEnabled: true,
    twoFactorDisabled: true,
    recoveryCodeUsed: true,
  });
  for (const [name, template] of Object.entries(templates)) {
    if (typeof template !== 'function') throw new ConfigError([`email.templates.${name} must be a function`]);
  }
}

/** Only system jobs from ub_auth carry template data. SQL hook results and older jobs are complete messages. */
export async function renderAuthEmail(
  message: EmailMessage,
  auth: unknown,
  templates: AuthEmailTemplates,
): Promise<EmailMessage> {
  const { kind, link, code, passkeyName, codesLeft } = (auth ?? {}) as Record<string, unknown>;
  if (typeof link !== 'string') return message;
  const { to } = message;
  const data = { to, link };

  async function render<T>(template: Template<T> | undefined, input: typeof data & T): Promise<EmailMessage> {
    if (!template) return message;
    let subject: string;
    let text: string;
    let html: string | undefined;
    try {
      ({ subject, text, html } = await template(input));
    } catch {
      // The worker persists errors in last_error. A renderer may have included the token or code in its error.
      throw new Error(`Failed to render the ${kind} email template`);
    }
    if (typeof subject !== 'string' || !subject.trim() || /[\r\n]/.test(subject) || [...subject].length > 998) {
      throw new Error(`The ${kind} email template needs a single-line subject of 1 to 998 characters`);
    }
    if (typeof text !== 'string' || !text.trim() || (html !== undefined && typeof html !== 'string')) {
      throw new Error(`The ${kind} email template needs a text body and optional HTML string`);
    }
    return { to, subject, text, ...(html === undefined ? {} : { html }) };
  }

  switch (kind) {
    case 'verification':
      return render(templates.verification, data);
    case 'password_reset':
      return render(templates.passwordReset, data);
    case 'email_login':
      return typeof code === 'string' ? render(templates.emailLogin, { ...data, code }) : message;
    case 'passkey_added':
      return typeof passkeyName === 'string' ? render(templates.passkeyAdded, { ...data, passkeyName }) : message;
    case 'two_factor_enabled':
      return render(templates.twoFactorEnabled, data);
    case 'two_factor_disabled':
      return render(templates.twoFactorDisabled, data);
    case 'recovery_code_used':
      return typeof codesLeft === 'number' ? render(templates.recoveryCodeUsed, { ...data, codesLeft }) : message;
    default:
      return message;
  }
}
