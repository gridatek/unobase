/** @unobase/email: sends the emails enqueued in SQL, as jobs (docs/features/email.md). */
export { email } from './feature.ts';
export { createMailer, type EmailMessage, emailMessage, type Mailer, SEND_EMAIL, sendEmailHandler } from './mailer.ts';
