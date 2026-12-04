import { Hono } from 'hono';

import type { Db } from './db.ts';

/**
 * The HTTP app. Step 1 of docs/backend-node.md: only the health check. RPC, auth and storage come next.
 */
export function createApp(db: Db): Hono {
  const app = new Hono();

  // Same path and body as the Java backend (Spring Boot Actuator).
  app.get('/actuator/health', async (c) => {
    try {
      await db.sql`SELECT 1`;
      return c.json({ status: 'UP' });
    } catch {
      return c.json({ status: 'DOWN' }, 503);
    }
  });

  return app;
}
