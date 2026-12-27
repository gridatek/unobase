import { expect, test } from '@playwright/test';

import { at, move, newGame, open, PASSWORD, play, player, score, takeCoin, uniqueEmail, where } from './pages';

for (const request of ['rpc/players', 'rpc/game', 'auth/get-session']) {
  test(`an interrupted ${request} while joining the game: an error, then a fresh board on reload`, async ({ page }) => {
    const errors: Error[] = [];
    page.on('pageerror', (error) => errors.push(error));
    await page.route(`**/api/${request}`, (route) => route.abort(), { times: 1 });
    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('Reload');
    await page.reload();
    await expect(page.getByRole('alert')).toBeEmpty();
    await play(page, 'Ada');
    expect(errors).toEqual([]);
  });
}

test('someone plays without an account, and anyone with the link watches', async ({ browser }) => {
  const game = newGame();
  const [ada, visitor] = [await open(browser, game), await open(browser, game)];
  await expect(visitor.getByRole('status')).toHaveText('You are watching.');
  await play(ada, 'Ada');
  await expect(player(visitor, 'Ada')).toBeVisible();
  await expect(score(visitor, 'Ada')).toHaveText('Ada 0');

  await takeCoin(ada, 'Ada');
  for (const page of [ada, visitor]) await expect(score(page, 'Ada')).toHaveText('Ada 1');

  // Who comes later sees the same.
  const late = await open(browser, game);
  await at(late, 'Ada', await where(ada, 'Ada'));
  await expect(score(late, 'Ada')).toHaveText('Ada 1');

  // Last: the step may land on the next coin.
  const place = await move(ada, 'Ada');
  for (const page of [visitor, late]) await at(page, 'Ada', place);
});

test('two players see each other; one who leaves is not on the board anymore, and is back where they were', async ({ browser }) => {
  const game = newGame();
  const [ada, bob] = [await open(browser, game), await open(browser, game)];
  await play(ada, 'Ada');
  await play(bob, 'Bob');
  await at(ada, 'Bob', await where(bob, 'Bob'));
  await at(bob, 'Ada', await where(ada, 'Ada'));

  const place = await where(bob, 'Bob');
  await bob.goto('about:blank');
  await expect(player(ada, 'Bob')).toBeHidden();
  await expect(score(ada, 'Bob')).toHaveText('Bob 0');
  await bob.goto(`/?game=${game}`);
  await expect(bob.getByRole('status')).toHaveText('You play as Bob.');
  await at(ada, 'Bob', place);
});

test('a guest who signs up is the same player, and logs in on another device', async ({ browser }) => {
  const game = newGame();
  const [ada, visitor] = [await open(browser, game), await open(browser, game)];
  await play(ada, 'Ada');
  await takeCoin(ada, 'Ada');
  const place = await where(ada, 'Ada');

  const email = uniqueEmail();
  await ada.getByLabel('Email').fill(email);
  await ada.getByLabel('Password').fill(PASSWORD);
  await ada.getByRole('button', { name: 'Sign up' }).click();
  await expect(ada.getByTestId('account')).toHaveText(email);
  for (const page of [ada, visitor]) {
    await at(page, 'Ada', place);
    await expect(page.getByRole('list', { name: 'Scores' }).getByRole('listitem')).toHaveText(['Ada 1']);
  }
  await at(visitor, 'Ada', await move(ada, 'Ada'));

  const phone = await open(browser, game);
  await phone.getByLabel('Email').fill(email);
  await phone.getByLabel('Password').fill(PASSWORD);
  await phone.getByRole('button', { name: 'Log in' }).click();
  await expect(phone.getByRole('status')).toHaveText('You play as Ada.');
  await at(ada, 'Ada', await move(phone, 'Ada'));

  // Logged out: watching.
  await phone.getByRole('button', { name: 'Log out' }).click();
  await expect(phone.getByRole('status')).toHaveText('You are watching.');
  await expect(player(phone, 'Ada')).toBeVisible();
});

test('with no game in the address, a new one; its link is the address', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/\?game=[0-9a-f]{8}$/);
  await play(page, 'Ada');
});
