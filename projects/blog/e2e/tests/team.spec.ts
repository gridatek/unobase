import { expect, type Page, test } from '@playwright/test';

import { passwordLink } from './password-link';

/** unobase/db/seeds/local: she has the role `admin`. */
const GRACE = { email: 'grace@blog.localhost', password: 'correct-horse-battery' };

async function logIn(page: Page, { email, password }: { email: string; password: string }) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('banner')).toContainText('Hello');
}

async function add(page: Page, { name, email, role }: { name: string; email: string; role: 'Author' | 'Admin' }) {
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Role').selectOption({ label: role });
  await page.getByRole('button', { name: 'Add' }).click();
}

const roles = async (page: Page, email: string) => {
  const found = await page.request.get(`/api/auth/admin/list-users?searchField=email&searchValue=${encodeURIComponent(email)}`);
  return (await found.json()).users.map(({ role }: { role: string }) => role.split(',').sort());
};

test('an admin adds an author, who chooses a password from the email and writes a post', async ({ page, browser, request, baseURL }) => {
  const linus = { name: 'Linus', email: `linus-${Date.now()}@blog.localhost`, password: 'chosen-by-linus' };
  await logIn(page, GRACE);
  await page.getByRole('link', { name: 'Team' }).click();
  await add(page, { ...linus, role: 'Author' });
  await expect(page.getByRole('status')).toHaveText('Linus gets an email, with a link to choose a password.');
  expect(await roles(page, linus.email)).toEqual([['author', 'user']]);

  const theirs = await (await browser.newContext()).newPage();
  await theirs.goto(await passwordLink(request, baseURL!, linus.email));
  await theirs.getByLabel('New password').fill(linus.password);
  await theirs.getByRole('button', { name: 'Save' }).click();
  await expect(theirs).toHaveURL('/login');
  await logIn(theirs, linus);
  await expect(theirs.getByRole('link', { name: 'Team' })).toHaveCount(0);
  await theirs.getByRole('link', { name: 'Write' }).click();
  await theirs.getByLabel('Title').fill(`By Linus ${Date.now()}`);
  await theirs.getByLabel('Text').fill('My first post here.');
  await theirs.getByRole('button', { name: 'Publish' }).click();
  await expect(theirs.getByRole('article')).toContainText('My first post here.');
  await theirs.context().close();
});

test('then another admin, on the same page; an address that has an account is refused', async ({ page }) => {
  const email = `edsger-${Date.now()}@blog.localhost`;
  await logIn(page, GRACE);
  await page.goto('/team');
  await add(page, { name: 'Ada', email: 'ada@blog.localhost', role: 'Admin' });
  await expect(page.getByRole('alert')).toContainText('User already exists');
  expect(await roles(page, 'ada@blog.localhost')).toEqual([['author']]);
  await add(page, { name: 'Edsger', email, role: 'Admin' });
  await expect(page.getByRole('status')).toContainText('Edsger gets an email');
  expect(await roles(page, email)).toEqual([['admin', 'user']]);
  await page.getByRole('button', { name: 'Add someone else' }).click();
  await expect(page.getByLabel('Name')).toHaveValue('');
});

test('the account is made and its email could not be asked for: the page says what to do', async ({ page }) => {
  const email = `barbara-${Date.now()}@blog.localhost`;
  await logIn(page, GRACE);
  await page.goto('/team');
  await page.route('**/api/auth/request-password-reset', (route) => route.abort());
  await add(page, { name: 'Barbara', email, role: 'Author' });
  await expect(page.getByRole('alert')).toHaveText('Barbara has an account, but the email could not be sent. They can ask for it with “Forgot your password?”.');
  expect(await roles(page, email)).toEqual([['author', 'user']]);
});

test('someone who signed up: no page, no role asked for at the signup, and the API refuses', async ({ page, baseURL }) => {
  const headers = { origin: baseURL! };
  const account = { name: 'Bob', email: `bob-team-${Date.now()}@blog.localhost`, password: 'correct-horse-battery' };
  expect((await page.request.post('/api/auth/sign-up/email', { headers, data: { ...account, role: 'admin' } })).status()).toBe(400);
  expect((await page.request.post('/api/auth/sign-up/email', { headers, data: account })).status()).toBe(200);
  await page.goto('/team');
  await expect(page.getByRole('banner')).toContainText('Hello Bob');
  await expect(page.getByRole('link', { name: 'Team' })).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveText('Only admins add people here.');
  await expect(page.getByRole('textbox')).toHaveCount(0);
  const made = await page.request.post('/api/auth/admin/create-user', { headers, data: { name: 'Eve', email: `eve-${account.email}`, role: 'admin' } });
  expect(made.status()).toBe(403);
});

test('a visitor is sent to log in, and the API refuses', async ({ page, baseURL }) => {
  await page.goto('/team');
  await expect(page).toHaveURL('/login');
  const made = await page.request.post('/api/auth/admin/create-user', { headers: { origin: baseURL! }, data: { name: 'Eve', email: 'eve@blog.localhost', role: 'admin' } });
  expect(made.status()).toBe(401);
});
