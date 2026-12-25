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

export const EMAIL_PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/g;

/** Check the templates before the worker takes its first job. Omitted parts keep the queued defaults. */
export function readEmailTemplates(read: (key: string) => string, problems: string[]): EmailTemplates {
  const templates: EmailTemplates = {};
  for (const [name, variables] of Object.entries(AUTH_EMAIL_VARIABLES)) {
    const prefix = `email.templates.${name}`;
    const subject = read(`${prefix}.subject`);
    const text = read(`${prefix}.text`);
    const html = read(`${prefix}.html`);
    if (read(`${prefix}.html-file`)) {
      problems.push(`${prefix}.html-file needs unobase backend-config to embed the file`);
    }
    if (!subject && !text && !html) continue;
    if (subject && (!subject.trim() || /[\r\n]/.test(subject) || [...subject].length > 998 || subject.includes('{{'))) {
      problems.push(`${prefix}.subject must be a single line of 1 to 998 characters without template variables`);
    }
    for (const [field, value] of Object.entries({ text, html })) {
      if (!value) continue;
      const literal = value.replace(EMAIL_PLACEHOLDER, (_, key: string) => {
        if (!variables.some((v) => v === key)) problems.push(`${prefix}.${field}: unknown variable "${key}"`);
        return '';
      });
      if (!value.trim() || literal.includes('{{')) problems.push(`${prefix}.${field}: invalid email template`);
    }
    templates[name as keyof EmailTemplates] = {
      ...(subject && { subject }),
      ...(text && { text }),
      ...(html && { html }),
    };
  }
  return templates;
}
