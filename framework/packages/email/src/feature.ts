import type { Feature } from '@unobase/core';
import '@unobase/jobs';

import { createMailer, type Mailer, SEND_EMAIL, sendEmailHandler } from './mailer.ts';

declare module '@unobase/core' {
  interface Backend {
    /** Sends the `send_email` jobs (the email feature). */
    mailer?: Mailer;
    email?: Mailer;
  }
}

/** The email feature (docs/features/email.md): sends the emails enqueued by `ub_email.send()` in SQL, as jobs. */
export function email(): Feature {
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
      backend.jobs!.handle(SEND_EMAIL, sendEmailHandler(mailer));
      backend.email = backend.mailer = mailer;
    },
  };
}
