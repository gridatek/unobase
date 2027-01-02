import { randomUUID } from 'node:crypto';

import { type Browser, expect, type Page } from '@playwright/test';

/** What the tests do on the dashboard's screens. */
export const BASE_URL = process.env['E2E_BASE_URL'] ?? 'http://localhost:10700';
export const PASSWORD = 'correct-horse-battery';
export const ADMIN = 'admin@dashboard.localhost';
export const uniqueEmail = () => `dashboard-${randomUUID()}@example.com`;

export const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** A new user of the project, who signs up in its app: here by the API. Logged in, their email. */
export async function signUp(page: Page): Promise<string> {
  const email = uniqueEmail();
  const data = { name: 'Ada Lovelace', email, password: PASSWORD };
  expect((await page.request.post('/api/auth/sign-up/email', { data, headers: { Origin: BASE_URL } })).ok()).toBe(true);
  await page.goto('/');
  await expect(page.getByTestId('current-user')).toHaveText(email);
  return email;
}

export async function logIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/login');
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(password);
  await button(page, 'Log in').click();
}

/** A page, by the menu. */
export async function open(page: Page, name: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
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
