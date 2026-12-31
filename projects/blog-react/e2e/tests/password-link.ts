import { type APIRequestContext, expect } from '@playwright/test';

/** Mailpit, which gets this machine's emails, is five ports after the blog. */
const mailpit = (baseURL: string) => process.env['E2E_MAILPIT_URL'] ?? baseURL.replace(/00$/, '05');

/** The link to choose a password, in the email that this address got. */
export async function passwordLink(request: APIRequestContext, baseURL: string, email: string): Promise<string> {
  let link: string | undefined;
  await expect(async () => {
    const { messages } = await (await request.get(`${mailpit(baseURL)}/api/v1/search?query=to:${email}`)).json();
    for (const { ID } of messages) {
      const { Text } = await (await request.get(`${mailpit(baseURL)}/api/v1/message/${ID}`)).json();
      link ??= Text.match(/http\S+reset-password\S+/)?.[0];
    }
    expect(link).toBeTruthy();
  }).toPass({ timeout: 15_000 });
  return link!;
}
