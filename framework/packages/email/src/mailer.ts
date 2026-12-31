import nodemailer from 'nodemailer';

import type { UnobaseConfig } from '@unobase/core';
import type { EmailTexts } from '@unobase/core/internal';
import { type JobHandler, NoRetry } from '@unobase/jobs';

import { renderBuiltInEmail, renderCustomEmail } from './templates.ts';

/** The job kind of an email (docs/features/email.md): enqueued by `ub.send_email()` or `ub.send_template()` in SQL, sent by the backend. */
export const SEND_EMAIL = 'send_email';

/** One email, as `ub.send_email()` puts it in the job's payload. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Sends emails: over SMTP, or on this machine to the log when no SMTP server is set. */
export interface Mailer {
  /** For the startup log, e.g. `smtp (smtp.example.com:587)`, `log (no email.smtp.host)` or `none (no email.smtp.host)`. */
  readonly description: string;
  send(message: EmailMessage): Promise<void>;
}

/** How long to wait for the server to answer a new connection, then between its answers: a job waiting keeps its place. */
const CONNECTION_TIMEOUT_MS = 20_000;
const SILENCE_TIMEOUT_MS = 60_000;

export function createMailer(
  email: Pick<UnobaseConfig['email'], 'from' | 'smtp'>,
  log: (line: string) => void = console.log,
  environment = 'local',
): Mailer {
  const { smtp, from } = email;
  // A deployment's log has other readers than the one the email is for: its links and codes log in. Failed, the job keeps it.
  if (!smtp.host && environment !== 'local') {
    return {
      description: 'none (no email.smtp.host)',
      send: async () => {
        throw new Error(`Not sent: no email.smtp.host in ${environment}`);
      },
    };
  }
  if (!smtp.host) {
    return {
      description: 'log (no email.smtp.host)',
      send: async (message) => {
        log(`Unobase: email to ${message.to}: ${message.subject}\n${message.text}`);
      },
    };
  }
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.security === 'tls',
    requireTLS: smtp.security === 'starttls',
    ignoreTLS: smtp.security === 'none',
    auth: smtp.username ? { user: smtp.username, pass: smtp.password } : undefined,
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    socketTimeout: SILENCE_TIMEOUT_MS,
  });
  return {
    description: `smtp (${smtp.host}:${smtp.port}, ${smtp.security})`,
    send: async (message) => {
      await transport.sendMail({
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
    },
  };
}

/** The `send_email` job handler: reads the payload `ub.send_email()` wrote, and sends it, unless its link or code is over. */
export function sendEmailHandler(mailer: Mailer, texts?: EmailTexts): JobHandler {
  return async (job) => {
    const { auth, validUntil, template } = (job.payload ?? {}) as { auth?: unknown; validUntil?: string; template?: unknown };
    // A name or a value that is missing is tried again: during a deployment, the next backend may have it.
    const message = emailMessage(texts && typeof template === 'string' ? renderCustomEmail(job.payload, texts) : job.payload);
    if (validUntil && Date.parse(validUntil) < Date.now()) {
      throw new NoRetry('Not sent: its link or code no longer works');
    }
    if (texts && job.runAs === 'system') {
      await mailer.send(renderBuiltInEmail(message, auth, texts));
    } else {
      await mailer.send(message);
    }
  };
}

/** Checks a `send_email` payload: ub.send_email() writes it, but a job can also be enqueued by hand. */
function emailMessage(payload: unknown): EmailMessage {
  const { to, subject, text, html } = (payload ?? {}) as Record<string, unknown>;
  if (typeof to !== 'string' || typeof subject !== 'string' || typeof text !== 'string') {
    throw new Error('A send_email job needs "to", "subject" and "text" strings: enqueue it with ub.send_email()');
  }
  if (html !== undefined && typeof html !== 'string') {
    throw new Error('A send_email job\'s "html" must be a string');
  }
  return { to, subject, text, ...(html === undefined ? {} : { html }) };
}
