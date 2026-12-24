import { expect, type Page, test } from '@playwright/test';

import { inbox, mailpitUrl } from '../../../demo/e2e/tests/mailpit';
import { addNote, button, signUp } from './pages';

/**
 * Better Auth UI's organizations, unchanged, on Better Auth's plugin given to auth() (docs/auth/plugins.md); and the
 * app's own tab in them: the organization's notes, by the project's SQL, for its members only.
 */
const notes = (page: Page) => page.getByTestId('notes').getByRole('listitem');
const switcher = (page: Page) => button(page, 'Organization');
const member = (page: Page, email: string) =>
  page.getByRole('grid', { name: 'Members' }).getByRole('row').filter({ hasText: email });

/** A new organization: its name. */
async function create(page: Page): Promise<string> {
  const name = `Acme ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto('/settings/organizations');
  await button(page, 'Create organization').first().click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: 'Create organization' }).click();
  await expect(dialog).toHaveCount(0);
  return name;
}

/** Chooses it in the header, which leads to its notes. */
async function open(page: Page, name: string): Promise<void> {
  await page.goto('/');
  await switcher(page).click();
  await page.getByRole('menuitem', { name }).click();
  await expect(page.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true');
}

/** Calls a function of the API from the page, with its session. */
const call = (page: Page, name: string, body: object) =>
  page.evaluate(
    async ([name, body]) => {
      const response = await fetch(`/api/rpc/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
    [name, body] as const,
  );

test('an organization: a member by invitation, its notes for its members only', async ({ page, browser }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  await signUp(page);
  await addNote(page, 'Only mine');
  const name = await create(page);
  await open(page, name);
  await expect(notes(page)).toHaveCount(0);
  await addNote(page, 'For all of us');

  // Invited by email: the link leads to the page that accepts it.
  const phone = await (await browser.newContext()).newPage();
  const email = await signUp(phone, { name: 'Grace Hopper' });
  await page.getByRole('tab', { name: 'People' }).click();
  await button(page, 'Invite member').first().click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('textbox', { name: 'Email' }).fill(email);
  await dialog.getByRole('button', { name: 'Role' }).click();
  await page.getByRole('option', { name: 'Member' }).click();
  await page.keyboard.press('Escape'); // closes the list: it takes several roles
  await dialog.getByRole('button', { name: 'Invite member' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await inbox(email)).map((e) => e.subject)).toContain(`Join ${name}`);
  const { text } = (await inbox(email)).find((e) => e.subject === `Join ${name}`)!;
  await phone.goto(/https?:\/\/\S+/.exec(text)![0]);
  await button(phone, 'Accept').click();
  await expect(phone.getByTestId('current-user')).toHaveText(email);

  await open(phone, name);
  await expect(notes(phone)).toHaveText(['For all of us']);
  await addNote(phone, 'From Grace');
  await open(page, name);
  await expect(notes(page)).toHaveText(['For all of us', 'From Grace']);

  // Someone else, who knows the organization's id: nothing to read, nothing to write.
  const [{ id }] = await page.evaluate(async () => (await fetch('/api/auth/organization/list')).json());
  const stranger = await (await browser.newContext()).newPage();
  await signUp(stranger);
  expect(await call(stranger, 'organization_notes', { organization_id: id })).toEqual({ status: 200, body: [] });
  expect((await call(stranger, 'add_organization_note', { organization_id: id, note: 'Hello' })).status).toBe(403);

  // Taken out by its owner: no longer theirs to read.
  await page.getByRole('tab', { name: 'People' }).click();
  await member(page, email).getByRole('button', { name: 'Remove member' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove member' }).click();
  await expect(member(page, email)).toHaveCount(0);
  expect(await call(phone, 'organization_notes', { organization_id: id })).toEqual({ status: 200, body: [] });
  await phone.context().close();
  await stranger.context().close();
});

test('from an organization back to my own notes', async ({ page }) => {
  await signUp(page);
  await addNote(page, 'Only mine');
  await open(page, await create(page));
  await switcher(page).click();
  await page.getByRole('menuitem', { name: 'Ada Lovelace' }).click();
  await expect(page.getByTestId('current-user')).toBeVisible();
  await expect(notes(page)).toHaveText(['Only mine']);
});
