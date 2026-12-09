/**
 * Keycloak, the demo's login provider (docs/auth/social-login.md, `unobase compose --profile keycloak`): its users, created
 * through its admin API. Set E2E_KEYCLOAK_URL (CI: http://localhost:10107); without it, the provider tests are skipped.
 */
import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export const keycloakUrl = process.env['E2E_KEYCLOAK_URL'];

const REALM = 'demo';
export const KEYCLOAK_PASSWORD = 'keycloak-password';

async function adminToken(): Promise<string> {
  const response = await fetch(`${keycloakUrl}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: 'admin' }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { access_token: string }).access_token;
}

/** A new Keycloak user with a verified email (a new address unless given), and KEYCLOAK_PASSWORD. */
export async function keycloakUser(email = `kc-${randomUUID()}@example.com`): Promise<{ email: string }> {
  const response = await fetch(`${keycloakUrl}/admin/realms/${REALM}/users`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await adminToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: email,
      email,
      emailVerified: true,
      firstName: 'Test',
      lastName: 'User',
      enabled: true,
      credentials: [{ type: 'password', value: KEYCLOAK_PASSWORD, temporary: false }],
    }),
  });
  expect(response.status).toBe(201);
  return { email };
}

/** On Keycloak's login page: logs in, and waits to be back on the app. */
export async function keycloakLogin(page: Page, email: string): Promise<void> {
  await page.waitForURL(/\/realms\/demo\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(KEYCLOAK_PASSWORD);
  await page.locator('#kc-login').click();
  await page.waitForURL((url) => !url.pathname.startsWith('/realms/'));
}
