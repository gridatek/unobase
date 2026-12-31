import type { Feature } from '@unobase/core';
import { checkOptions } from '@unobase/core/internal';
import '@unobase/jobs';

import { isDeviceCheck, pushRoutes } from './routes.ts';
import { checkKeys, SEND_PUSH, sendPushHandler } from './sender.ts';
import { forgetOtherServices } from './services.ts';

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
  const services = options.services ?? [];
  return {
    name: 'push',
    needs: ['auth', 'jobs'],
    isOpen: isDeviceCheck,
    setup({ config, db, jobs, log }) {
      if (config.push) checkKeys(config.push);
      else log('push = off (no push.public-key)');
      jobs!.handle(SEND_PUSH, sendPushHandler(db, config, services));
    },
    routes(backend) {
      pushRoutes(backend, services);
    },
    async start({ config, db }) {
      // For `ub.send_push()`, whoever calls it: the devices it can reach, none when push is off.
      const key = config.push?.publicKey ?? null;
      await db.sql`UPDATE ub.push_key SET public_key = ${key} WHERE public_key IS DISTINCT FROM ${key}`;
      await forgetOtherServices(db, services);
    },
  };
}
