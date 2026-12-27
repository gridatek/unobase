import { expect, test } from '@playwright/test';

const TITLE = 'One server for everything';

test.describe('without JavaScript: what the server sends', () => {
  test.use({ javaScriptEnabled: false });

  test('the posts, then one of them, with its title', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Hello', exact: true })).toBeVisible();
    await page.getByRole('link', { name: TITLE }).click();
    await expect(page).toHaveURL('/posts/one-server');
    await expect(page.getByRole('article')).toContainText('The pages and the API are the same Node.js app.');
    await expect(page).toHaveTitle(TITLE);
  });

  test('a post there is none of, or any other address: a page that says so, with a 404', async ({ page }) => {
    for (const address of ['/posts/nothing', '/nowhere']) {
      expect((await page.goto(address))?.status()).toBe(404);
      await expect(page.getByRole('alert')).toHaveText('There is no such page.');
    }
  });
});

test('in the browser: the first page asks for nothing more, the next one for its post, without a reload', async ({ page }) => {
  const asked: string[] = [];
  const errors: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    // But for React Router's own list of the pages.
    if (['fetch', 'document'].includes(request.resourceType()) && pathname !== '/__manifest') asked.push(pathname);
  });
  page.on('console', (message) => void (message.type() === 'error' && errors.push(message.text())));
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(page.getByRole('link', { name: 'Hello', exact: true })).toBeVisible();
  expect(asked).toEqual(['/']);
  await page.getByRole('link', { name: TITLE }).click();
  await expect(page.getByRole('article')).toContainText('the same Node.js app');
  await expect(page).toHaveTitle(TITLE);
  expect([asked, errors]).toEqual([['/', '/posts/one-server.data'], []]);
});

test('the API, on the same address', async ({ request }) => {
  const posts = await (await request.get('/api/posts')).json();
  expect(posts.map((post: { slug: string }) => post.slug)).toEqual(expect.arrayContaining(['one-server', 'hello']));
  const none = await request.get('/api/posts/nothing');
  expect([none.status(), (await none.json()).error]).toEqual([404, 'not_found']);
});
