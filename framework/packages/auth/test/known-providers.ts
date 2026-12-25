/**
 * Google, GitHub, Apple, Microsoft and Facebook for the tests (docs/auth/social-login.md, "Tests"): copies of them on this
 * machine, those of the `emulate` package, and Facebook's, made here with it. The backend and the test's browser call
 * the real addresses, those Better Auth has: `fetch` takes them to the copies, and refuses any other.
 */
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { mock } from 'node:test';

import { createEmulator, defineEmulator } from 'emulate';

import { Browser } from './browser.ts';

const SECRET = 'provider-secret';
const APPLE_CLIENTS = { web: 'com.example.web', app: 'com.example.app', other: 'com.example.other' };
/** Where a phone's own dialog gives its answer. */
const PHONE = 'https://phone.example/';

/** The backend's settings: its client at each of them. */
export const PROVIDER_SETTINGS: Record<string, string> = {
  ...Object.fromEntries(
    ['google', 'github', 'microsoft', 'facebook'].flatMap((id) => [
      [`auth.providers.${id}.client-id`, `${id}-client`],
      [`auth.providers.${id}.client-secret`, SECRET],
    ]),
  ),
  'auth.providers.microsoft.tenant': 'common',
  'auth.providers.apple.client-id': APPLE_CLIENTS.web,
  'auth.providers.apple.bundle-id': APPLE_CLIENTS.app,
  'auth.providers.apple.team-id': 'TEAM123',
  'auth.providers.apple.key-id': 'KEY123',
  'auth.providers.apple.private-key': generateKeyPairSync('ec', { namedCurve: 'P-256' })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString(),
};

type ProviderId = 'google' | 'github' | 'apple' | 'microsoft' | 'facebook';

/** Whose copy answers for a real host. */
const HOSTS: Record<string, ProviderId> = {
  'accounts.google.com': 'google',
  'oauth2.googleapis.com': 'google',
  'www.googleapis.com': 'google',
  'github.com': 'github',
  'api.github.com': 'github',
  'appleid.apple.com': 'apple',
  'login.microsoftonline.com': 'microsoft',
  'graph.microsoft.com': 'microsoft',
  'www.facebook.com': 'facebook',
  'graph.facebook.com': 'facebook',
};

interface Person {
  name: string;
  email?: string;
}

/** Starts the copies, with the people on their login pages and the client of a backend at this address. Answers how to stop. */
export async function startProviders(backendUrl: string, people: Record<ProviderId, Person[]>): Promise<() => Promise<void>> {
  const client = (id: ProviderId, client_id = `${id}-client`) => ({
    client_id,
    client_secret: SECRET,
    name: 'Our app',
    redirect_uris: [`${backendUrl}/api/auth/callback/${id}`, PHONE],
  });
  const port = Object.fromEntries(
    await Promise.all(Object.keys(people).map(async (id) => [id, await freePort()] as const)),
  ) as Record<ProviderId, number>;
  // baseUrl: the address in the tokens (their issuer) and the pages.
  const copies = await Promise.all([
    createEmulator({
      service: 'google',
      port: port.google,
      baseUrl: 'https://accounts.google.com',
      seed: { google: { users: people.google, oauth_clients: [client('google'), client('google', 'google-other')] } },
    }),
    createEmulator({
      service: 'github',
      port: port.github,
      baseUrl: 'https://github.com',
      seed: {
        github: {
          users: people.github.map((user) => ({ ...user, login: user.name.toLowerCase().replace(' ', '-') })),
          oauth_apps: [client('github')],
        },
      },
    }),
    createEmulator({
      service: 'apple',
      port: port.apple,
      baseUrl: 'https://appleid.apple.com',
      seed: {
        apple: {
          users: people.apple,
          oauth_clients: Object.values(APPLE_CLIENTS).map((id) => ({ ...client('apple', id), team_id: 'TEAM123' })),
        },
      },
    }),
    createEmulator({
      service: 'microsoft',
      port: port.microsoft,
      baseUrl: 'https://login.microsoftonline.com',
      seed: { microsoft: { users: people.microsoft, oauth_clients: [client('microsoft')] } },
    }),
    createEmulator({
      service: facebook,
      port: port.facebook,
      seed: { users: people.facebook, client: client('facebook') },
    }),
  ]);

  const { fetch } = globalThis;
  const routed = mock.method(globalThis, 'fetch', (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return fetch(input, init);
    const id = HOSTS[url.hostname];
    if (!id) throw new Error(`No copy of ${url.origin} for the tests (known-providers.ts)`);
    // The copies have two of them elsewhere: Google's tokens, and Microsoft's without the tenant.
    if (url.hostname === 'oauth2.googleapis.com') url.pathname = `/oauth2${url.pathname}`;
    url.pathname = url.pathname.replace('/common/', '/');
    return fetch(`http://127.0.0.1:${port[id]}${url.pathname}${url.search}`, init);
  });
  return async () => {
    routed.mock.restore();
    await Promise.all(copies.map((copy) => copy.close()));
  };
}

/** What Better Auth asks Facebook: its login page, a token, whose token it is, their profile. */
const facebook = defineEmulator({
  name: 'facebook',
  state: () => ({ users: [] as Person[], client: { client_id: '', client_secret: '', redirect_uris: [] as string[] } }),
  setup({ app, state: { users, client } }) {
    // Codes and tokens end with the user's place in the list: code-0, token-0.
    const userOf = (key: string | undefined) => users[Number(key?.split('-')[1])];
    app.get('/:version/dialog/oauth', (c) => {
      const back = c.req.query('redirect_uri') ?? '';
      if (c.req.query('client_id') !== client.client_id || !client.redirect_uris.includes(back)) return c.text('Unknown app', 400);
      const field = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${value}"/>`;
      const fields = field('redirect_uri', back) + field('state', c.req.query('state'));
      return c.html(users.map(({ name }, i) => `<form method="post" action="/choose">${fields}${field('user', i)}${name}</form>`).join(''));
    });
    app.post('/choose', async (c) => {
      const { redirect_uri, state, user } = (await c.req.parseBody()) as Record<string, string>;
      return c.redirect(`${redirect_uri}?${new URLSearchParams({ code: `code-${user}`, state: state! })}`);
    });
    app.post('/:version/oauth/access_token', async (c) => {
      const form = (await c.req.parseBody()) as Record<string, string>;
      const ours = form['client_id'] === client.client_id && form['client_secret'] === client.client_secret;
      if (!ours || !userOf(form['code']) || !client.redirect_uris.includes(form['redirect_uri']!)) {
        return c.json({ error: { message: 'Error validating the code' } }, 400);
      }
      return c.json({ access_token: form['code']!.replace('code', 'token'), token_type: 'bearer', expires_in: 5_183_944 });
    });
    app.get('/debug_token', (c) => {
      const token = c.req.query('input_token');
      const ours = c.req.query('access_token') === `${client.client_id}|${client.client_secret}`;
      return c.json({ data: { is_valid: ours && !!userOf(token), app_id: client.client_id, user_id: token } });
    });
    app.get('/me', (c) => {
      const token = c.req.header('Authorization')?.replace('Bearer ', '');
      const user = userOf(token);
      if (!user) return c.json({ error: { message: 'Invalid token' } }, 400);
      return c.json({ ...user, id: token, picture: { data: { url: 'https://facebook.example/picture' } } });
    });
  },
});

/** On a provider's login page, the button of this person. Answers where the backend sends the browser back. */
export async function chooseUser(browser: Browser, page: string, name: string): Promise<URL> {
  // From the provider's site: the browser sends the backend none of its cookies (SameSite=Lax) with a form.
  const theirs = new Browser(browser.base, browser.address, new URL(page).origin);
  const send = ({ action, fields }: Form) =>
    theirs.request('POST', action, fields.toString(), { 'Content-Type': 'application/x-www-form-urlencoded' });

  const buttons = await forms(await theirs.get(page), page);
  const button = buttons.find(({ html }) => html.includes(name));
  if (!button) throw new Error(`${name} isn't on ${page}`);
  let answer = await send(button);
  // Apple's next page sends itself to the backend.
  const [sent] = answer.status === 200 ? await forms(answer, page) : [];
  if (sent) answer = await send(sent);
  const back = (await browser.get(answer.headers.get('location')!)).headers.get('location');
  if (!back) throw new Error(`${page}: ${answer.status}, and the browser isn't sent back`);
  return new URL(back);
}

interface Form {
  action: string;
  fields: URLSearchParams;
  html: string;
}

async function forms(answer: { text(): Promise<string> }, page: string): Promise<Form[]> {
  // Apple's has the user's name in JSON.
  const plain = (text: string) => text.replaceAll('&quot;', '"').replaceAll('&amp;', '&');
  return [...(await answer.text()).matchAll(/<form[^>]* action="([^"]*)"[^>]*>(.*?)<\/form>/gs)].map(([, action, html]) => ({
    action: new URL(plain(action!), page).href,
    fields: new URLSearchParams([...html!.matchAll(/name="([^"]*)" value="([^"]*)"/g)].map(([, key, value]) => [key!, plain(value!)])),
    html: html!,
  }));
}

/** The ID token that Google's or Apple's own dialog on a phone gives an app with this client id. */
export async function dialogToken(id: 'google' | 'apple', clientId: string, email: string): Promise<string> {
  const [dialog, tokens] = {
    google: ['https://accounts.google.com/o/oauth2/v2/auth/callback', 'https://oauth2.googleapis.com/token'],
    apple: ['https://appleid.apple.com/auth/authorize/callback', 'https://appleid.apple.com/auth/token'],
  }[id] as [string, string];
  const post = (url: string, form: Record<string, string>) =>
    fetch(url, { method: 'POST', body: new URLSearchParams({ client_id: clientId, ...form }), redirect: 'manual' });
  const chosen = await post(dialog, { email, redirect_uri: PHONE });
  const code = new URL(chosen.headers.get('location')!).searchParams.get('code')!;
  const answer = await post(tokens, { grant_type: 'authorization_code', code, client_secret: SECRET });
  return ((await answer.json()) as { id_token: string }).id_token;
}

export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
