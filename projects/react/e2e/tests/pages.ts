import { randomUUID } from 'node:crypto';

import { expect, type Page } from '@playwright/test';

/** What the tests do on Better Auth UI's own login screens, unchanged, on an Unobase backend. */
export const PASSWORD = 'correct-horse-battery';
export const uniqueEmail = () => `react-${randomUUID()}@example.com`;

export const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

export async function signUp(page: Page, name = 'Ada Lovelace'): Promise<string> {
  const email = uniqueEmail();
  await page.goto('/auth/sign-up');
  await field(page, 'Name').fill(name);
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(PASSWORD);
  await button(page, 'Sign Up').click();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  return email;
}

export async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/auth/sign-in');
  await field(page, 'Email').fill(email);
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
