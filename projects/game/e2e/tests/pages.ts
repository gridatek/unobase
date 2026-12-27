import { randomUUID } from 'node:crypto';

import { type Browser, expect, type Page } from '@playwright/test';

export const PASSWORD = 'correct-horse-battery';
export const uniqueEmail = () => `game-${randomUUID()}@example.com`;
export const newGame = () => randomUUID().slice(0, 8);

/** Someone else, on their own device, who opens the game's link. */
export async function open(browser: Browser, game: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/?game=${game}`);
  await expect(page.getByRole('status')).not.toBeEmpty();
  return page;
}

export async function play(page: Page, name: string): Promise<void> {
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(page.getByRole('status')).toHaveText(`You play as ${name}.`);
  await expect(player(page, name)).toBeVisible();
}

/** On the board. */
export const player = (page: Page, name: string) => page.getByTestId('board').getByTitle(name, { exact: true });
export const score = (page: Page, name: string) => page.getByRole('list', { name: 'Scores' }).getByText(name, { exact: true }).locator('..');

type Cell = [x: number, y: number];

const cellOf = async (page: Page, of: ReturnType<typeof player>): Promise<Cell> =>
  [Number(await of.getAttribute('data-x')), Number(await of.getAttribute('data-y'))];

export const where = (page: Page, name: string): Promise<Cell> => cellOf(page, player(page, name));

export const at = (page: Page, name: string, [x, y]: Cell) =>
  expect(player(page, name)).toHaveAttribute('data-cell', `${x},${y}`);

/** One step, once it is seen on the player's own board: where they are now. */
async function step(page: Page, name: string, key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'): Promise<Cell> {
  const [x, y] = await where(page, name);
  const to = { ArrowLeft: [x - 1, y], ArrowRight: [x + 1, y], ArrowUp: [x, y - 1], ArrowDown: [x, y + 1] }[key] as Cell;
  await page.keyboard.press(key);
  await at(page, name, to);
  return to;
}

/** One step, where there is room. */
export const move = async (page: Page, name: string): Promise<Cell> =>
  step(page, name, (await where(page, name))[0] > 0 ? 'ArrowLeft' : 'ArrowRight');

/** Walks to the coin. */
export async function takeCoin(page: Page, name: string): Promise<void> {
  const [coinX, coinY] = await cellOf(page, page.getByTestId('coin'));
  let [x, y] = await where(page, name);
  // Already there: it has to come back.
  if (x === coinX && y === coinY) [x, y] = await move(page, name);
  while (x !== coinX) [x, y] = await step(page, name, x < coinX ? 'ArrowRight' : 'ArrowLeft');
  while (y !== coinY) [x, y] = await step(page, name, y < coinY ? 'ArrowDown' : 'ArrowUp');
}
