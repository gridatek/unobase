import { expect, test } from '@playwright/test';
import { PASSWORD, uniqueEmail } from '../helpers';

test('sign up, create a project, upload a file, log out and log back in', async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');

  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toContainText(email);

  await page.getByTestId('project-name').fill('My first project');
  await page.getByTestId('create-project').click();
  await expect(page.getByTestId('projects')).toContainText('My first project');

  await page.getByTestId('file-input').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('some notes'),
  });
  await expect(page.getByTestId('files')).toContainText('notes.txt');

  await page.getByTestId('logout').click();
  await expect(page.getByTestId('email')).toBeVisible();

  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('login').click();
  await expect(page.getByTestId('projects')).toContainText('My first project');
  await expect(page.getByTestId('files')).toContainText('notes.txt');
});

test('a wrong password shows an error', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('email').fill(uniqueEmail());
  await page.getByTestId('password').fill('wrong-password');
  await page.getByTestId('login').click();
  await expect(page.getByTestId('error')).toContainText('Invalid email or password');
});

test('the API documentation link is only in development builds', async ({ page }) => {
  // The stack under test runs the production build (nginx) and the backend in prod mode, which serves no /docs.
  await page.goto('/');
  await expect(page.getByTestId('email')).toBeVisible();
  await expect(page.getByTestId('api-docs')).toHaveCount(0);
});
