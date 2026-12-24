import { expect, test } from '@playwright/test';
import { anonymousClient, PASSWORD, signup, uniqueEmail } from '../helpers';

/** Better Auth's endpoints (docs/auth/authentication.md) on the demo's backend, through its frontend's proxy. */
const newUser = () => ({ email: uniqueEmail(), password: PASSWORD, name: '' });

test('signup returns the user, a token and an HttpOnly session cookie', async () => {
  const anon = await anonymousClient();
  const user = newUser();
  const response = await anon.post('/api/auth/sign-up/email', { data: user });

  expect(response.status()).toBe(200);
  expect((await response.json()).user.email).toBe(user.email);
  expect(response.headers()['set-auth-token']).toBeTruthy();
  const cookie = response.headers()['set-cookie'];
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=Lax');

  // The cookie alone authenticates the next request.
  const session = await anon.get('/api/auth/get-session');
  expect((await session.json()).user.email).toBe(user.email);
  expect((await anon.post('/api/rpc/list_my_projects', { data: {} })).status()).toBe(200);
  await anon.dispose();
});

test('signing up twice with the same email is rejected', async () => {
  const anon = await anonymousClient();
  const user = newUser();
  await anon.post('/api/auth/sign-up/email', { data: user });
  const again = await anon.post('/api/auth/sign-up/email', { data: user });
  expect(again.status()).toBe(422);
  await anon.dispose();
});

test('weak passwords and invalid emails are rejected', async () => {
  const anon = await anonymousClient();
  for (const wrong of [{ password: 'short' }, { email: 'not-an-email' }]) {
    expect((await anon.post('/api/auth/sign-up/email', { data: { ...newUser(), ...wrong } })).status()).toBe(400);
  }
  await anon.dispose();
});

test('login works with the right password only', async () => {
  const { email } = await signup();
  const anon = await anonymousClient();

  const wrong = await anon.post('/api/auth/sign-in/email', { data: { email, password: 'wrong-password' } });
  expect(wrong.status()).toBe(401);

  const right = await anon.post('/api/auth/sign-in/email', { data: { email, password: PASSWORD } });
  expect(right.status()).toBe(200);
  expect((await right.json()).user.email).toBe(email);
  await anon.dispose();
});

test('a bearer token authenticates, and logout revokes it', async () => {
  const user = await signup();
  expect((await user.api.post('/api/rpc/list_my_projects', { data: {} })).status()).toBe(200);

  expect((await user.api.post('/api/auth/sign-out')).status()).toBe(200);
  expect((await user.api.post('/api/rpc/list_my_projects', { data: {} })).status()).toBe(401);
});

test('requests without a session are anonymous', async () => {
  const anon = await anonymousClient();
  expect(await (await anon.get('/api/auth/get-session')).json()).toBeNull();
  expect((await anon.post('/api/rpc/list_my_projects', { data: {} })).status()).toBe(401);
  await anon.dispose();
});
