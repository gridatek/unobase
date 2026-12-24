import { expect, test } from '@playwright/test';
import { anonymousClient, PASSWORD, signup } from '../helpers';

/**
 * App roles (docs/auth/authentication.md, "Roles"): given in SQL or by an admin. The demo's local seed makes
 * admin@demo.localhost an admin (db/seeds/local/R__4_010_admin.sql); admin_overview is for admins only.
 */
const ADMIN = 'admin@demo.localhost';

test('a new user has the role user only: the admin function refuses them', async () => {
  const user = await signup();
  expect((await (await user.api.get('/api/auth/get-session')).json()).user.roles).toEqual(['user']);
  const refused = await user.api.post('/api/rpc/admin_overview', { data: {} });
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toEqual({ error: 'forbidden', message: 'This needs the admin role' });
});

test('the admin sees their role and the admin overview', async () => {
  const anon = await anonymousClient();
  const login = await anon.post('/api/auth/sign-in/email', { data: { email: ADMIN, password: PASSWORD } });
  expect(login.status()).toBe(200);
  expect((await (await anon.get('/api/auth/get-session')).json()).user.roles).toEqual(['admin']);

  const overview = await anon.post('/api/rpc/admin_overview', { data: {} });
  expect(overview.status()).toBe(200);
  const figures = await overview.json();
  expect(figures.users).toBeGreaterThanOrEqual(1);
  expect(figures.projects).toBeGreaterThanOrEqual(0);
  await anon.dispose();
});
