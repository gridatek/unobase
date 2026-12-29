import { expect, test } from '@playwright/test';

import { ACCOUNTS, ADMIN, SHOP, shopInbox, shopLogin, uniqueEmail } from './apps';

test('a new user signs up on the login server for the shop, orders, and gets the email', async ({ page }) => {
  const email = uniqueEmail();
  await shopLogin(page, email, true);
  // Not an admin in the shop: a role is given per app.
  await expect(page.getByTestId('admin')).toHaveCount(0);

  await page.getByTestId('product-Notebook').getByTestId('order').click();
  await expect(page.getByTestId('notice')).toContainText('Ordered: Notebook');
  await expect(page.getByTestId('order-Notebook').getByTestId('order-status')).toHaveText('placed');
  // The shop's copy of the user is the login server's user: the email goes to their address.
  expect(await shopInbox(email)).toContain('Your order: Notebook');

  // Logged in on the login server too: its own page shows the account.
  await page.goto(ACCOUNTS);
  await expect(page.getByTestId('current-user')).toContainText(email);
});

test('the tabs of the shop share one login: a new one is logged in, out of one is out of all', async ({ context }) => {
  const email = uniqueEmail();
  const first = await context.newPage();
  await shopLogin(first, email, true);
  const second = await context.newPage();
  await second.goto(SHOP);
  await expect(second.getByTestId('current-user')).toContainText(email);
  // Both refreshed the login with their page.
  await first.reload();
  await expect(first.getByTestId('current-user')).toContainText(email);

  await second.getByTestId('logout').click();
  await expect(second.getByTestId('login')).toBeVisible();
  await expect(first.getByTestId('error')).toHaveText('You were logged out.');
});

test('a picture uploads with the submitted product, even while typing the next one', async ({ page }) => {
  await shopLogin(page, ADMIN);
  const name = `Print ${Date.now()}`;
  const product = page.getByTestId('product-name');
  const price = page.getByTestId('product-price');
  const picture = page.getByTestId('product-picture');
  await product.fill(name);
  await price.fill('12.50');
  await picture.setInputFiles({ name: 'print.png', mimeType: 'image/png', buffer: PNG });
  await page.route('**/api/storage/files', async (route) => {
    await product.fill('Next print');
    await price.fill('25');
    await route.continue();
  });
  await page.getByTestId('add-product').click();
  await expect(page.getByTestId(`product-${name}`)).toContainText('12.50 €');
  await expect(product).toHaveValue('Next print');
  await expect(price).toHaveValue('25');
  await expect(picture).toHaveValue('');
});

test("the shop's admin adds a product with a picture, read straight from the storage", async ({ page }) => {
  await shopLogin(page, ADMIN);
  await expect(page.getByTestId('admin')).toBeVisible();

  const name = `Poster ${Date.now()}`;
  await page.getByTestId('product-name').fill(name);
  await page.getByTestId('product-price').fill('19.90');
  await page.getByTestId('product-picture').setInputFiles({ name: 'poster.png', mimeType: 'image/png', buffer: PNG });
  await page.getByTestId('add-product').click();

  const product = page.getByTestId(`product-${name}`);
  await expect(product).toContainText('19.90 €');
  const image = product.getByTestId('product-image');
  await expect(image).toBeVisible();
  // The public file loads, without the login.
  const src = await image.getAttribute('src');
  const response = await fetch(src!);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('image/webp');
});

test("an order's status changed by the admin shows at once on the buyer's page, and by email", async ({ browser }) => {
  const email = uniqueEmail();
  const buyer = await (await browser.newContext()).newPage();
  await shopLogin(buyer, email, true);
  await buyer.getByTestId('product-Hoodie').getByTestId('order').click();
  await expect(buyer.getByTestId('order-Hoodie').getByTestId('order-status')).toHaveText('placed');

  const admin = await (await browser.newContext()).newPage();
  await shopLogin(admin, ADMIN);
  await admin.getByTestId(`all-order-${email}`).getByTestId('set-status').selectOption('shipped');

  // No reload: the event on the buyer's channel.
  await expect(buyer.getByTestId('order-Hoodie').getByTestId('order-status')).toHaveText('shipped');
  expect(await shopInbox(email, 2)).toContain('Your order is shipped');
});

test('only an admin can change a gallery, even when a buyer knows the product ID', async ({ page }) => {
  const listing = page.waitForResponse('**/api/rpc/list_products');
  await shopLogin(page, uniqueEmail(), true);
  const response = await listing;
  const [product] = await response.json();
  const authorization = await response.request().headerValue('authorization');
  const denied = await page.request.post(new URL('set_product_images', response.url()).href, {
    headers: { authorization: authorization! },
    data: { product_id: product.id, previous_ids: product.image_ids, image_ids: [] },
  });
  expect(denied.status()).toBe(403);
});

test('a gallery keeps its cover order and removes both sizes of a discarded picture', async ({ page }) => {
  await shopLogin(page, ADMIN);
  const name = `Gallery ${Date.now()}`;
  await page.getByTestId('product-name').fill(name);
  await page.getByTestId('product-price').fill('15');
  await page.getByTestId('product-picture').setInputFiles(
    ['front.png', 'back.png'].map(name => ({ name, mimeType: 'image/png', buffer: PNG })),
  );
  await page.getByTestId('add-product').click();
  const product = page.getByTestId(`product-${name}`);
  await product.getByText('Pictures (2)').click();
  const cover = product.getByTestId('product-image');
  const first = await cover.getAttribute('src');
  const gallery = product.locator('details a');
  const original = await gallery.first().getAttribute('href');
  const second = await gallery.last().getAttribute('href');
  expect(first).not.toBe(original);
  const change = page.waitForRequest('**/api/rpc/set_product_images');
  await product.getByText('Make cover').click();
  await expect(gallery.first()).toHaveAttribute('href', second!);
  await expect(cover).not.toHaveAttribute('src', first!);
  // A second tab saved the same previous order. Its stale edit must not overwrite the new one.
  const stale = await page.request.fetch(await change);
  expect(stale.status()).toBe(400);
  expect((await stale.json()).message).toContain('pictures changed');
  await product.getByText('Remove').last().click();
  await expect(gallery).toHaveCount(1);
  expect((await fetch(first!)).status).toBe(404);
  expect((await fetch(original!)).status).toBe(404);
  await page.reload();
  await expect(product.locator('a').first()).toHaveAttribute('href', second!);
});

// A 3×2 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8AAQVDqPwMDAEHSBfsYFwTiAAAAAElFTkSuQmCC',
  'base64',
);
