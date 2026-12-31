import { randomUUID } from 'node:crypto';

import { type Browser, expect, type Page } from '@playwright/test';

/** What the tests do on the app's own screens. */
export const PASSWORD = 'correct-horse-battery';
export const ADMIN = 'admin@dashboard.localhost';
export const uniqueEmail = () => `dashboard-${randomUUID()}@example.com`;

export const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** A new account, logged in: its email. */
export async function signUp(page: Page): Promise<string> {
  const email = uniqueEmail();
  await page.goto('/signup');
  await field(page, 'Name').fill('Ada Lovelace');
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(PASSWORD);
  await button(page, 'Sign up').click();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  return email;
}

export async function logIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/login');
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(password);
  await button(page, 'Log in').click();
}

export async function logOut(page: Page): Promise<void> {
  await button(page, 'Log out').click();
  await expect(page).toHaveURL(/\/login$/);
}

/** Another browser, with a new account logged in. */
export async function someoneElse(browser: Browser): Promise<{ page: Page; email: string }> {
  const page = await (await browser.newContext()).newPage();
  return { page, email: await signUp(page) };
}

export const notes = (page: Page) => page.getByTestId('notes').getByRole('listitem');

export async function addNote(page: Page, note: string): Promise<void> {
  await field(page, 'New note').fill(note);
  await button(page, 'Add').click();
  await expect(notes(page).getByText(note)).toBeVisible();
}
