import { expect, test } from '@playwright/test';

/** unobase/db/seeds/local: she has the role `author`. */
const ADA = { email: 'ada@blog.localhost', password: 'correct-horse-battery' };

test('an interrupted logout keeps the page open and lets the author try again', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ADA.email);
  await page.getByLabel('Password').fill(ADA.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  const logout = page.getByRole('button', { name: 'Log out' });
  await page.route('**/api/auth/sign-out', (route) => route.abort(), { times: 1 });
  await logout.click();
  await expect(page.getByRole('alert')).toContainText('Could not log out');
  await logout.click();
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();
});

test('a visitor reads, and has a link to log in; writing is for authors', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('banner').getByRole('link')).toHaveText(['The blog', 'Log in']);
  await page.goto('/write');
  await expect(page.getByRole('alert')).toHaveText('Only authors write here.');
  await expect(page.getByRole('textbox')).toHaveCount(0);
  expect((await request.post('/api/posts', { data: { title: 'A title', body: 'A text' } })).status()).toBe(401);
});

test('an account without the role: no link to write, and the API refuses', async ({ page, baseURL }) => {
  const account = { name: 'Bob', email: `bob-${Date.now()}@blog.localhost`, password: 'correct-horse-battery' };
  const headers = { origin: baseURL! };
  expect((await page.request.post('/api/auth/sign-up/email', { headers, data: account })).status()).toBe(200);
  await page.goto('/');
  await expect(page.getByRole('banner')).toContainText('Hello Bob');
  await expect(page.getByRole('link', { name: 'Write' })).toHaveCount(0);
  expect((await page.request.post('/api/posts', { headers, data: { title: 'A title', body: 'A text' } })).status()).toBe(403);
});

test('a wrong password: the page says so', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ADA.email);
  await page.getByLabel('Password').fill('not-her-password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Invalid email or password');
  await expect(page).toHaveURL('/login');
});

test('Ada logs in, is greeted by the server, writes a post and logs out', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ADA.email);
  await page.getByLabel('Password').fill(ADA.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('banner')).toContainText('Hello Ada');

  // Her name is in what the server sends, which no cache may keep for others; the browser asks for it no more.
  const sent = await page.request.get('/');
  expect(await sent.text()).toContain('Ada');
  expect(sent.headers()['cache-control']).toBe('private, no-cache');
  const asked: string[] = [];
  page.on('request', (request) => void (request.url().includes('/api/') && asked.push(request.url())));
  await page.goto('/', { waitUntil: 'networkidle' });
  expect(asked).toEqual([]);

  const title = `Écrit at ${Date.now()}`;
  const publish = async () => {
    await page.getByRole('link', { name: 'Write' }).click();
    await page.getByLabel('Title').fill(title);
    await page.getByLabel('Text').fill('Written in the browser.');
    await page.getByRole('button', { name: 'Publish' }).click();
  };
  await publish();
  await expect(page).toHaveURL(`/posts/${title.toLowerCase().replace('é', 'e').replaceAll(' ', '-')}`);
  await expect(page.getByRole('article')).toContainText('Written in the browser.');
  await publish();
  await expect(page.getByRole('alert')).toHaveText('There is already a post with this title.');

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('banner').getByRole('link')).toHaveText(['The blog', 'Log in']);
});
