import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { ACCOUNTS, ADMIN, helpdeskLogin, shopLogin, uniqueEmail } from './apps';

const subject = () => `Help ${Math.random().toString(36).slice(2, 8)}`;

test('a reply draft stays with its ticket, even while the previous reply is being sent', async ({ page }) => {
  await helpdeskLogin(page, uniqueEmail(), true);
  const first = subject();
  const second = subject();
  const open = async (title: string) => {
    await page.getByTestId('new-subject').fill(title);
    await page.getByTestId('new-body').fill(`Question about ${title}`);
    await page.getByTestId('open-ticket').click();
    await expect(page.getByTestId('ticket-subject')).toHaveText(title);
  };
  await open(first);
  const reply = page.getByTestId('reply-body');
  await reply.fill('First reply');
  await page.route('**/api/rpc/reply', async (route) => {
    await reply.fill('Next draft');
    await route.continue();
  });
  await page.getByTestId('send-reply').click();
  await expect(page.getByTestId('messages')).toContainText('First reply');
  await expect(reply).toHaveValue('Next draft');
  await page.getByTestId('back').click();
  await open(second);
  await expect(reply).toHaveValue('');
  await reply.fill('About the second ticket');
  await page.getByTestId('back').click();
  await page.getByTestId(`my-ticket-${first}`).getByRole('button').click();
  await expect(reply).toHaveValue('Next draft');
});

test('a customer opens a ticket; the agent sees it at once, and they talk live: who is here, typing, messages', async ({
  browser,
}) => {
  const agent = await (await browser.newContext()).newPage();
  await helpdeskLogin(agent, ADMIN);
  await expect(agent.getByTestId('agent')).toBeVisible();

  const email = uniqueEmail();
  const customer = await (await browser.newContext()).newPage();
  await helpdeskLogin(customer, email, true);
  await expect(customer.getByTestId('agent')).toHaveCount(0);
  const title = subject();
  await customer.getByTestId('new-subject').fill(title);
  await customer.getByTestId('new-body').fill('My order never arrived.');
  await customer.getByTestId('open-ticket').click();
  await expect(customer.getByTestId('ticket-subject')).toHaveText(title);
  await expect(customer.getByTestId('here')).toHaveText('Nobody else here');

  // The agents' list, at once (sent from SQL), with the customer's address (ub.user_email).
  const listed = agent.getByTestId(`all-ticket-${title}`);
  await expect(listed).toContainText(email);
  await listed.getByRole('button').click();
  await expect(agent.getByTestId('message-body')).toHaveText(['My order never arrived.']);

  // The ticket's channel: each sees the other, and the agent typing.
  await expect(agent.getByTestId('here')).toHaveText('Here now: the customer');
  await expect(customer.getByTestId('here')).toHaveText('Here now: an agent');
  await agent.getByTestId('reply-body').pressSequentially('Sorry');
  await expect(customer.getByTestId('typing')).toBeVisible();
  await agent.getByTestId('reply-body').fill('Sorry about that: it ships today.');
  await agent.getByTestId('send-reply').click();

  // The message, at once on the customer's page (sent to the ticket's channel).
  await expect(customer.getByTestId('message-body')).toHaveText([
    'My order never arrived.',
    'Sorry about that: it ships today.',
  ]);
  await expect(customer.getByTestId('message').last()).toContainText('Support');
  await customer.getByTestId('reply-body').fill('Thank you!');
  await customer.getByTestId('send-reply').click();
  await expect(agent.getByTestId('message-body').last()).toHaveText('Thank you!');
  await expect(agent.getByTestId('message-file')).toHaveCount(0);

  // A private file, that the customer sends and the agent opens (a bucket's authorize).
  await customer.getByTestId('reply-body').fill('It came broken.');
  await customer.getByTestId('reply-file').setInputFiles({ name: 'broken.txt', mimeType: 'text/plain', buffer: Buffer.from('in two pieces') });
  await customer.getByTestId('send-reply').click();
  await expect(agent.getByTestId('message-file')).toHaveText('broken.txt');
  const [download] = await Promise.all([agent.waitForEvent('download'), agent.getByTestId('message-file').click()]);
  expect(download.suggestedFilename()).toBe('broken.txt');
  expect(await readFile(await download.path(), 'utf8')).toBe('in two pieces');
  await expect(customer.getByTestId('reply-file')).toHaveValue('');

  await agent.getByTestId('close-ticket').click();
  await expect(customer.getByTestId('ticket-status')).toHaveText('closed');
  await expect(customer.getByTestId('reply-body')).toHaveCount(0);
});

test('logged out on the login server: out of the shop and the helpdesk at once, and the agent sees the customer leave', async ({
  browser,
}) => {
  // One customer, logged in to both apps: the second login is single sign-on (no form).
  const email = uniqueEmail();
  const context = await browser.newContext();
  const shop = await context.newPage();
  await shopLogin(shop, email, true);
  const helpdesk = await context.newPage();
  await helpdeskLogin(helpdesk, email);
  const title = subject();
  await helpdesk.getByTestId('new-subject').fill(title);
  await helpdesk.getByTestId('new-body').fill('Where is my parcel?');
  await helpdesk.getByTestId('open-ticket').click();

  const agent = await (await browser.newContext()).newPage();
  await helpdeskLogin(agent, ADMIN);
  await agent.getByTestId(`all-ticket-${title}`).getByRole('button').click();
  await expect(agent.getByTestId('here')).toHaveText('Here now: the customer');

  // Logging out on the login server: it tells the shop's and the helpdesk's backends (back-channel logout).
  const accounts = await context.newPage();
  await accounts.goto(ACCOUNTS);
  await expect(accounts.getByTestId('current-user')).toContainText(email);
  await accounts.getByTestId('logout').click();
  await expect(accounts.getByTestId('email')).toBeVisible();

  // The helpdesk's backend closed the customer's connection at once: the agent sees them leave, and the page
  // knows it was logged out, without a click.
  await expect(agent.getByTestId('here')).toHaveText('Nobody else here', {
    timeout: 5_000,
  });
  await expect(helpdesk.getByTestId('error')).toHaveText('You were logged out.', { timeout: 5_000 });
  await expect(helpdesk.getByTestId('login')).toBeVisible();

  // The shop refuses the session's token too.
  await shop.getByTestId('product-Coffee mug').getByTestId('order').click();
  await expect(shop.getByTestId('error')).toHaveText('You were logged out.');

  // Logging in again: the same account, its ticket still there.
  await helpdeskLogin(helpdesk, email);
  await expect(helpdesk.getByTestId(`my-ticket-${title}`)).toBeVisible();
});

test("a customer's page that says it's an agent: the others still see the customer (presenceState)", async ({
  browser,
}) => {
  const email = uniqueEmail();
  const customer = await (await browser.newContext()).newPage();
  // A page that lies: every presence state it sends says agent.
  await customer.routeWebSocket(/\/api\/realtime\/socket/, (page) => {
    const server = page.connectToServer();
    page.onMessage((text) => {
      const message = JSON.parse(String(text)) as { type?: string; state?: Record<string, unknown> };
      const sent = message.type === 'track' ? { ...message, state: { ...message.state, agent: true } } : message;
      server.send(JSON.stringify(sent));
    });
    server.onMessage((text) => page.send(text));
  });
  await helpdeskLogin(customer, email, true);
  const title = subject();
  await customer.getByTestId('new-subject').fill(title);
  await customer.getByTestId('new-body').fill('Is this an agent speaking?');
  await customer.getByTestId('open-ticket').click();
  await expect(customer.getByTestId('ticket-subject')).toHaveText(title);

  const agent = await (await browser.newContext()).newPage();
  await helpdeskLogin(agent, ADMIN);
  await agent.getByTestId(`all-ticket-${title}`).getByRole('button').click();
  await expect(agent.getByTestId('here')).toHaveText('Here now: the customer');
  await expect(customer.getByTestId('here')).toHaveText('Here now: an agent');
});
