import type { Db, UnobaseConfig } from '@unobase/core';
import { type BetterAuthPlugin, getAuthStateVerificationIdentifier } from 'better-auth';
import { createAuthEndpoint, createAuthMiddleware } from 'better-auth/api';

import { setCaller } from './rules.ts';

/** What Unobase adds to Better Auth as a plugin of it. */
export function unobasePlugin(config: UnobaseConfig, db: Db) {
  return {
    id: 'unobase',
    // A project plugin may supply the session itself (an API key). Asking for it again would count the call twice.
    hooks: {
      before: [{
        matcher: (ctx) => !!ctx.request && !!ctx.context.session,
        handler: createAuthMiddleware(async (ctx) => setCaller(db, config, ctx.path, ctx.context.session!)),
      }],
    },
    // A provider's account opens one user's: Better Auth refuses the login when it finds two rows for it, which the same
    // login sent twice at once would make.
    schema: { account: { fields: {}, indexes: [{ fields: ['providerId', 'accountId'], unique: true }] } },
    endpoints: {
      /**
       * Linking without cookies (docs/auth/social-login.md): the app asked with its token (`/link-social`), and opens the
       * answer's `url` here, in the phone's browser, which gets the state cookie that the provider's callback wants.
       * Only for a link: a login started elsewhere would log this browser in to someone else's account.
       */
      openLink: createAuthEndpoint(
        '/providers/:provider/link',
        {
          method: 'GET',
          metadata: {
            openapi: {
              tags: ['Default'],
              description: 'Without cookies (a mobile app): opens the page to link a provider, in the browser',
              parameters: [
                { name: 'url', in: 'query', required: true, description: "The `url` of `/link-social`'s answer", schema: { type: 'string' } },
              ],
              responses: { '302': { description: "To the provider's page" } },
            },
          },
        },
        async (ctx) => {
          const { socialProviders, internalAdapter, baseURL, secret } = ctx.context;
          const refuse = (error: string, page = `${config.appUrl}/login`) =>
            ctx.redirect(`${page}${page.includes('?') ? '&' : '?'}error=${error}`);
          const provider = socialProviders.find(({ id }) => id === ctx.params.provider);
          const url = URL.parse(String(ctx.query?.['url']));
          const state = url?.searchParams.get('state');
          const saved = state && (await internalAdapter.findVerificationValue(getAuthStateVerificationIdentifier(state)));
          const { link, codeVerifier, errorURL } = saved
            ? (JSON.parse(saved.value) as { link?: { userId: string }; codeVerifier: string; errorURL?: string })
            : {};
          if (!provider || !url || !state || !link) throw refuse('state_mismatch');
          // Never another page (no open redirect).
          const page = await provider.createAuthorizationURL({ state, codeVerifier: codeVerifier!, redirectURI: `${baseURL}/callback/${provider.id}` });
          if (url.origin !== page.origin || url.pathname !== page.pathname) throw refuse('state_mismatch');
          // Whoever signed up with another person's address could send them this link, and get their provider's account.
          const user = await internalAdapter.findUserById(link.userId);
          if (!user?.emailVerified) throw refuse('email_not_verified', errorURL);
          const cookie = ctx.context.createAuthCookie('state');
          await ctx.setSignedCookie(cookie.name, state, secret, cookie.attributes);
          throw ctx.redirect(url.href);
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
