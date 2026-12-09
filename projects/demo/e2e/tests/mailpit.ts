/**
 * The emails the backend sent, caught by Mailpit (docs/features/email.md), through its API. Set E2E_MAILPIT_URL (CI:
 * http://localhost:10105, the Docker Compose stack); without it, the tests that read emails are skipped.
 */
import { expect } from '@playwright/test';

export const mailpitUrl = process.env['E2E_MAILPIT_URL'];

export interface Email {
  subject: string;
  from: string;
  text: string;
  html: string;
}

interface Summary {
  ID: string;
  Subject: string;
  From: { Name: string; Address: string };
}

/** The emails sent to an address, newest first, once at least `count` have arrived (10 seconds at most). */
export async function inbox(address: string, count = 1): Promise<Email[]> {
  if (!mailpitUrl) throw new Error('E2E_MAILPIT_URL is not set');
  let found: Summary[] = [];
  await expect
    .poll(
      async () => {
        const search = await fetch(`${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
        found = ((await search.json()) as { messages: Summary[] }).messages;
        return found.length;
      },
      { message: `${count} email(s) to ${address}`, timeout: 10_000 },
    )
    .toBeGreaterThanOrEqual(count);
  return Promise.all(
    found.map(async (m) => {
      const message = (await (await fetch(`${mailpitUrl}/api/v1/message/${m.ID}`)).json()) as {
        Text: string;
        HTML: string;
      };
      return {
        subject: m.Subject,
        from: m.From.Name ? `${m.From.Name} <${m.From.Address}>` : m.From.Address,
        text: message.Text,
        html: message.HTML,
      };
    }),
  );
}

/** The token of the link in the newest email to an address with this subject, once it has arrived. */
export async function linkToken(address: string, subject: string, count = 1): Promise<string> {
  const email = (await inbox(address, count)).find((e) => e.subject === subject);
  expect(email, `an email "${subject}" to ${address}`).toBeTruthy();
  const match = /\?token=([A-Za-z0-9_-]+)/.exec(email!.text);
  expect(match, 'a link with a token').toBeTruthy();
  return match![1]!;
}
