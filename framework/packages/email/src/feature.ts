import type { Feature } from '@unobase/core';
import { DOCS } from '@unobase/core/internal';
import '@unobase/jobs';

import { createMailer, type Mailer, SEND_EMAIL, sendEmailHandler } from './mailer.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** Sends the `send_email` jobs (the email feature). */
    email?: Mailer;
  }
}

/** The email feature (docs/features/email.md): sends the emails enqueued by `ub.send_email()` in SQL, as jobs. */
export function email(): Feature {
  return {
    name: 'email',
    needs: ['jobs'],
    setup(backend) {
      const { config, log } = backend;
      const mailer = createMailer(config.email, console.log, config.environment);
      log(`email = ${mailer.description}`);
      if (!config.email.smtp.host && config.environment !== 'local') {
        log(`warning: no email.smtp.host in ${config.environment}: no email is sent, each is a failed job (${DOCS}/deploy/email-provider.md)`);
      }
      backend.jobs!.handle(SEND_EMAIL, sendEmailHandler(mailer, config.email.templates));
      backend.email = mailer;
    },
  };
}
