import type { Feature } from '@unobase/core';
import { checkOptions } from '@unobase/core/internal';
import '@unobase/jobs';

import { pushRoutes } from './routes.ts';
import { checkKeys, SEND_PUSH, sendPushHandler } from './sender.ts';

export interface PushOptions {
  /**
   * Other push services to accept, by their host's name, as well as Chrome's, Edge's, Firefox's and Safari's. The backend
   * calls the addresses that the users' browsers give it there.
   */
  services?: readonly string[];
}

/** The push feature (docs/features/push.md): sends the notifications of `ub.send_push()` to the users' devices, as jobs. */
export function push(options: PushOptions = {}): Feature {
  checkOptions('push', options, { services: true });
  return {
    name: 'push',
    needs: ['auth', 'jobs'],
    setup({ config, db, jobs, log }) {
      if (config.push) checkKeys(config.push);
      else log('push = off (no push.public-key)');
      jobs!.handle(SEND_PUSH, sendPushHandler(db, config.push));
    },
    routes(backend) {
      pushRoutes(backend, options.services ?? []);
    },
  };
}
