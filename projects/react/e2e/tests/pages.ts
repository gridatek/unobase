import { randomUUID } from 'node:crypto';

import { expect, type Page } from '@playwright/test';

/** What the tests do on Better Auth UI's own login screens, unchanged, on an Unobase backend. */
export const PASSWORD = 'correct-horse-battery';
const uniqueEmail = () => `react-${randomUUID()}@example.com`;
/** Letters, digits, `_` and `.` only: Better Auth's rule. */
export const newUsername = () => `ada_${randomUUID().slice(0, 8)}`;

export const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** A new account: its email. */
export async function signUp(page: Page, { name = 'Ada Lovelace', username = newUsername() } = {}): Promise<string> {
  const email = uniqueEmail();
  await page.goto('/auth/sign-up');
  await field(page, 'Name').fill(name);
  await field(page, 'Username').fill(username);
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(PASSWORD);
  await button(page, 'Sign Up').click();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  return email;
}

/** By username or email: one field takes both. */
export async function signIn(page: Page, name: string, password = PASSWORD): Promise<void> {
  await page.goto('/auth/sign-in');
  await field(page, 'Username').fill(name);
  await field(page, 'Password').fill(password);
  await button(page, 'Sign In').click();
}

export async function signOut(page: Page): Promise<void> {
  await page.goto('/auth/sign-out');
  await expect(page).toHaveURL(/\/auth\/sign-in/);
}

export async function addNote(page: Page, note: string): Promise<void> {
  await page.getByLabel('New note').fill(note);
  await button(page, 'Add').click();
  await expect(page.getByTestId('notes').getByRole('listitem').getByText(note)).toBeVisible();
}
