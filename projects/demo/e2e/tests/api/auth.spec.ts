import { expect, test } from '@playwright/test';
import { anonymousClient, PASSWORD, signup, uniqueEmail } from '../helpers';

test('signup returns the user, a token and an HttpOnly session cookie', async () => {
  const anon = await anonymousClient();
  const email = uniqueEmail();
  const response = await anon.post('/auth/signup', { data: { email, password: PASSWORD } });

  expect(response.status()).toBe(201);
  const body = await response.json();
  expect(body.user.email).toBe(email);
  expect(body.token).toBeTruthy();
  const cookie = response.headers()['set-cookie'];
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=Strict');

  // The cookie alone authenticates the next request.
  const me = await anon.get('/auth/me');
  expect(me.status()).toBe(200);
  expect((await me.json()).email).toBe(email);
  await anon.dispose();
});

test('signing up twice with the same email is rejected', async () => {
  const anon = await anonymousClient();
  const email = uniqueEmail();
  await anon.post('/auth/signup', { data: { email, password: PASSWORD } });
  const again = await anon.post('/auth/signup', { data: { email, password: PASSWORD } });
  expect(again.status()).toBe(409);
  await anon.dispose();
});

test('weak passwords and invalid emails are rejected', async () => {
  const anon = await anonymousClient();
  expect((await anon.post('/auth/signup', { data: { email: uniqueEmail(), password: 'short' } })).status()).toBe(400);
  expect((await anon.post('/auth/signup', { data: { email: 'not-an-email', password: PASSWORD } })).status()).toBe(400);
  await anon.dispose();
});

test('login works with the right password only', async () => {
  const user = await signup();
  const anon = await anonymousClient();

  const wrong = await anon.post('/auth/login', { data: { email: user.email, password: 'wrong-password' } });
  expect(wrong.status()).toBe(401);

  const right = await anon.post('/auth/login', { data: { email: user.email, password: PASSWORD } });
  expect(right.status()).toBe(200);
  expect((await right.json()).user.email).toBe(user.email);
  await anon.dispose();
});

test('a bearer token authenticates, and logout revokes it', async () => {
  const user = await signup();
  expect((await user.api.get('/auth/me')).status()).toBe(200);

  expect((await user.api.post('/auth/logout')).status()).toBe(204);
  expect((await user.api.get('/auth/me')).status()).toBe(401);
});

test('requests without a session are anonymous', async () => {
  const anon = await anonymousClient();
  expect((await anon.get('/auth/me')).status()).toBe(401);
  await anon.dispose();
});

test('a body that is not a JSON object is rejected', async () => {
  const anon = await anonymousClient();
  for (const data of ['not json', '["a", "list"]']) {
    const response = await anon.post('/auth/login', { data, headers: { 'Content-Type': 'application/json' } });
    expect(response.status()).toBe(400);
    expect((await response.json()).error).toBe('invalid_body');
  }
  await anon.dispose();
});
