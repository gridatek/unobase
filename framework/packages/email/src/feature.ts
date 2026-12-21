import type { Feature } from '@unobase/core';
import { checkOptions } from '@unobase/core/internal';
import '@unobase/jobs';

import { createMailer, type Mailer, SEND_EMAIL, sendEmailHandler } from './mailer.ts';
import { type AuthEmailTemplates, checkTemplates } from './templates.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** Sends the `send_email` jobs (the email feature). */
    email?: Mailer;
  }
}

export interface EmailOptions {
  /** Render selected authentication messages when the worker sends them. */
  templates?: AuthEmailTemplates;
}

/** The email feature (docs/features/email.md): sends the emails enqueued by `ub_email.send()` in SQL, as jobs. */
export function email(options: EmailOptions = {}): Feature {
  checkOptions('email', options, { templates: true });
  const { templates } = options;
  if (templates !== undefined) checkTemplates(templates);
  return {
    name: 'email',
    needs: ['jobs'],
    setup(backend) {
      const { config, log } = backend;
      const mailer = createMailer(config.email);
      log(`email = ${mailer.description}`);
      if (!config.email.smtp.host && config.environment !== 'local') {
        log(`warning: no email.smtp.host in ${config.environment}: emails are only written to the log`);
      }
      backend.jobs!.handle(SEND_EMAIL, sendEmailHandler(mailer, templates));
      backend.email = mailer;
    },
  };
}
