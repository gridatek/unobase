import { expect, type Page, test } from '@playwright/test';

/** Mailpit, which gets this machine's emails, is five ports after the blog. */
const mailpit = (baseURL: string) => process.env['E2E_MAILPIT_URL'] ?? baseURL.replace(/00$/, '05');

async function logIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}

test('a new account reads, and gets a new password from the link in an email', async ({ page, request, baseURL }) => {
  const email = `eve-${Date.now()}@blog.localhost`;
  await page.goto('/login');
  await page.getByRole('link', { name: 'Make an account' }).click();
  await page.getByLabel('Name').fill('Eve');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('the-first-password');
  await page.getByRole('button', { name: 'Make an account' }).click();
  await expect(page.getByRole('banner')).toContainText('Hello Eve');
  await expect(page.getByRole('link', { name: 'Write' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Log out' }).click();

  await page.getByRole('link', { name: 'Log in' }).click();
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible(); // the page before has an Email too
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send me a link' }).click();
  await expect(page.getByRole('status')).toHaveText('If there is an account with this address, the link is on its way.');

  let link: string | undefined;
  await expect(async () => {
    const { messages } = await (await request.get(`${mailpit(baseURL!)}/api/v1/search?query=to:${email}`)).json();
    for (const { ID } of messages) {
      const { Text } = await (await request.get(`${mailpit(baseURL!)}/api/v1/message/${ID}`)).json();
      link ??= Text.match(/http\S+reset-password\S+/)?.[0];
    }
    expect(link).toBeTruthy();
  }).toPass({ timeout: 15_000 });

  await page.goto(link!);
  await page.getByLabel('New password').fill('the-second-password');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL('/login');
  await logIn(page, email, 'the-first-password');
  await expect(page.getByRole('alert')).toHaveText('Invalid email or password');
  await logIn(page, email, 'the-second-password');
  await expect(page.getByRole('banner')).toContainText('Hello Eve');

  // The link works once.
  await page.goto(link!);
  await expect(page.getByRole('alert')).toHaveText('This link is too old, or was used already. Ask for another one.');
  await expect(page.getByRole('textbox')).toHaveCount(0);
});

test('an address that has an account: the page says so', async ({ page }) => {
  await page.goto('/signup');
  await page.getByLabel('Name').fill('Ada');
  await page.getByLabel('Email').fill('ada@blog.localhost');
  await page.getByLabel('Password').fill('another-password');
  await page.getByRole('button', { name: 'Make an account' }).click();
  await expect(page.getByRole('alert')).toContainText('User already exists');
});

test('Ada changes her post, whose address stays, then deletes it; the posts of others are not hers', async ({ page, baseURL }) => {
  await logIn(page, 'ada@blog.localhost', 'correct-horse-battery');
  await expect(page.getByRole('banner')).toContainText('Hello Ada');
  const headers = { origin: baseURL! };
  const slug = `draft-${Date.now()}`;
  await page.request.post('/api/posts', { headers, data: { title: slug, body: 'First version.' } });

  await page.goto(`/posts/${slug}`);
  await page.getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByLabel('Text')).toHaveValue('First version.');
  await page.getByLabel('Title').fill('A better title');
  await page.getByLabel('Text').fill('Second version.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(`/posts/${slug}`);
  await expect(page.getByRole('heading', { name: 'A better title' })).toBeVisible();
  await expect(page.getByRole('article')).toContainText('Second version.');

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL('/');
  expect((await page.request.get(`/api/posts/${slug}`)).status()).toBe(404);

  await page.goto('/posts/hello');
  await expect(page.getByRole('article')).toContainText('The first post');
  await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);
  await page.goto('/posts/hello/edit');
  await expect(page.getByRole('alert')).toHaveText('This post is someone else’s.');
  expect((await page.request.put('/api/posts/hello', { headers, data: { title: 'Mine', body: 'Mine' } })).status()).toBe(404);
  expect((await page.request.delete('/api/posts/hello', { headers })).status()).toBe(404);
  expect((await page.request.get('/api/posts/hello')).status()).toBe(200);
});

test('a visitor changes nothing', async ({ page }) => {
  for (const address of ['/write', '/posts/hello/edit']) {
    await page.goto(address);
    await expect(page.getByRole('alert')).toHaveText('Only authors write here.');
  }
  expect((await page.request.put('/api/posts/hello', { data: { title: 'Mine', body: 'Mine' } })).status()).toBe(401);
  expect((await page.request.delete('/api/posts/hello')).status()).toBe(401);
});
