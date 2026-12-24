/**
 * The React demo's backend: Hono with the Unobase features it uses (docs/get-started/backend.md). Its login is Better
 * Auth's, at /api/auth: the frontend uses Better Auth's own client and ready-made screens.
 *
 * Run: npx nx dev react-backend (unobase up, then this backend in dev mode)
 */
import { createServer } from 'node:http';

import { getRequestListener } from '@hono/node-server';
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { email } from '@unobase/email';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { openapi } from '@unobase/openapi';
import { rpc } from '@unobase/rpc';
import { organization, username } from 'better-auth/plugins';
import { Hono } from 'hono';

const app = new Hono();
const unobase = await mountUnobase(app, {
  features: [
    // Better Auth's plugins (docs/auth/plugins.md): their tables and columns are in unobase/db/migrations, V2 and V4.
    auth({
      plugins: [
        organization({ sendInvitationEmail }),
        // One name to log in with. Its second one, to display, would keep the old username after a change.
        username({ displayUsername: false }),
      ],
    }),
    rpc(),
    jobs(),
    email(),
    // In dev mode: the API's documentation at /api/docs, and the functions' answers checked against their types.
    openapi(),
    // Better Auth's admin endpoints. Its page isn't served: the frontend has Better Auth UI's.
    admin({ page: false }),
  ],
});
app.onError(unobaseErrorHandler(unobase));
app.notFound(unobaseNotFoundHandler());

/** Better Auth UI's page of the invitation: they log in there, or sign up with this address, then accept. */
async function sendInvitationEmail(invitation: { id: string; email: string; organization: { name: string } }) {
  const { name } = invitation.organization;
  const link = `${unobase.config.appUrl}/auth/accept-invitation?invitationId=${invitation.id}`;
  const text = `You are invited to join ${name}:\n\n${link}`;
  await unobase.db.asSystem((sql) => sql`SELECT ub.send_email(${invitation.email}, ${`Join ${name}`}, ${text})`);
}

const server = createServer(getRequestListener(app.fetch));
await unobase.start(server);
server.listen(unobase.config.port, () => unobase.log(`listening on port ${unobase.config.port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    // The requests in progress are answered, then the database closes.
    server.close(() => void unobase.close());
    void unobase.stop();
  });
}
