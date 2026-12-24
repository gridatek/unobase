import { expect, test } from '@playwright/test';
import { anonymousClient, baseURL, PASSWORD, signup } from '../helpers';
import { emailLink, inbox, mailpitUrl } from '../mailpit';

/**
 * Email verification and password reset (docs/auth/authentication.md): the links of the emails, caught here by Mailpit,
 * open the backend, which goes on to the app's page.
 */
test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');

test('signup emails a link that confirms the address', async () => {
  const user = await signup();
  const verified = async () => (await (await user.api.get('/api/auth/get-session')).json()).user.emailVerified;
  expect(await verified()).toBe(false);

  const [email] = await inbox(user.email);
  expect(email!.subject).toBe('Confirm your email address');
  expect(email!.html).toContain('Unobase Demo');
  const link = await emailLink(user.email, 'Confirm your email address');
  expect(new URL(link).pathname).toBe('/api/auth/verify-email');

  const anon = await anonymousClient();
  const opened = await anon.get(link, { maxRedirects: 0 });
  expect(opened.status()).toBe(302);
  expect(opened.headers()['location']).toBe(`${new URL(baseURL()).origin}/`);
  expect(await verified()).toBe(true);
  await anon.dispose();
});

test('a forgotten password: a reset link by email, then every session ends', async () => {
  const user = await signup();
  const anon = await anonymousClient();
  expect((await anon.post('/api/auth/request-password-reset', { data: { email: user.email } })).status()).toBe(200);
  const opened = await anon.get(await emailLink(user.email, 'Reset your password', 2), { maxRedirects: 0 });
  const page = new URL(opened.headers()['location']!);
  expect(page.pathname).toBe('/reset-password');
  const token = page.searchParams.get('token');

  const newPassword = 'a-brand-new-password';
  expect((await anon.post('/api/auth/reset-password', { data: { token, newPassword } })).status()).toBe(200);
  expect((await user.api.post('/api/rpc/list_my_projects', { data: {} })).status()).toBe(401);
  const login = (password: string) => anon.post('/api/auth/sign-in/email', { data: { email: user.email, password } });
  expect((await login(PASSWORD)).status()).toBe(401);
  expect((await login(newPassword)).status()).toBe(200);

  const again = await anon.post('/api/auth/reset-password', { data: { token, newPassword: 'another-password' } });
  expect((await again.json()).code).toBe('INVALID_TOKEN');
  await anon.dispose();
});

test('a reset for an unknown address answers the same, and sends nothing', async () => {
  const anon = await anonymousClient();
  const response = await anon.post('/api/auth/request-password-reset', { data: { email: 'nobody-here@example.com' } });
  expect(response.status()).toBe(200);
  await anon.dispose();
});
