/** @unobase/email: sends the emails enqueued in SQL, as jobs (docs/features/email.md). */
export { email, type EmailOptions } from './feature.ts';
export type { AuthEmailTemplates } from './templates.ts';
export { createMailer, type EmailMessage, emailMessage, type Mailer, SEND_EMAIL, sendEmailHandler } from './mailer.ts';
