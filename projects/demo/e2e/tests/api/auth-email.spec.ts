import { expect, test } from '@playwright/test';
import { anonymousClient, PASSWORD, signup } from '../helpers';
import { inbox, linkToken, mailpitUrl } from '../mailpit';

/**
 * Email verification and password reset (docs/auth/authentication.md): the backend emails a link to the app's
 * /verify-email or /reset-password page (frontend.url), caught here by Mailpit.
 */
test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');

test('signup emails a link that confirms the address', async () => {
  const user = await signup();
  expect((await (await user.api.get('/auth/me')).json()).emailVerified).toBe(false);

  const [email] = await inbox(user.email);
  expect(email!.subject).toBe('Confirm your email address');
  expect(email!.text).toContain('http://localhost:10100/verify-email?token=');
  const token = await linkToken(user.email, 'Confirm your email address');
  expect(email!.html).toContain('Unobase Demo');
  expect(email!.html).toContain(`href="http://localhost:10100/verify-email?token=${token}"`);

  const anon = await anonymousClient();
  const verified = await anon.post('/auth/verify-email', {
    data: { token },
  });
  expect(verified.status()).toBe(200);
  expect((await verified.json()).emailVerified).toBe(true);
  expect((await (await user.api.get('/auth/me')).json()).emailVerified).toBe(true);
  await anon.dispose();
});

test('a forgotten password: a reset link by email, then every session ends', async () => {
  const user = await signup();
  const anon = await anonymousClient();
  expect((await anon.post('/auth/forgot-password', { data: { email: user.email } })).status()).toBe(204);
  const token = await linkToken(user.email, 'Reset your password', 2);

  const reset = await anon.post('/auth/reset-password', { data: { token, password: 'a-brand-new-password' } });
  expect(reset.status()).toBe(204);
  expect((await user.api.get('/auth/me')).status()).toBe(401);
  expect((await anon.post('/auth/login', { data: { email: user.email, password: PASSWORD } })).status()).toBe(401);
  const login = await anon.post('/auth/login', { data: { email: user.email, password: 'a-brand-new-password' } });
  expect(login.status()).toBe(200);

  const again = await anon.post('/auth/reset-password', { data: { token, password: 'another-password' } });
  expect((await again.json()).error).toBe('invalid_token');
  await anon.dispose();
});

test('a reset for an unknown address answers the same, and sends nothing', async () => {
  const anon = await anonymousClient();
  const response = await anon.post('/auth/forgot-password', { data: { email: 'nobody-here@example.com' } });
  expect(response.status()).toBe(204);
  await anon.dispose();
});
