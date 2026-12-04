import { APIRequestContext, expect, request as playwrightRequest } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { checked } from './contract';

export const PASSWORD = 'correct-horse-battery';

export function uniqueEmail(): string {
  return `user-${randomUUID()}@example.com`;
}

export function baseURL(): string {
  return process.env['E2E_BASE_URL'] ?? 'http://localhost:10100';
}

/**
 * A new user with its own isolated HTTP client (Bearer token, no shared cookies).
 * The clients check every response against the framework spec (contract.ts).
 */
export interface TestUser {
  email: string;
  token: string;
  api: APIRequestContext;
}

export async function anonymousClient(): Promise<APIRequestContext> {
  return checked(await playwrightRequest.newContext({ baseURL: baseURL() }));
}

export async function signup(): Promise<TestUser> {
  const email = uniqueEmail();
  const anon = await anonymousClient();
  const response = await anon.post('/auth/signup', { data: { email, password: PASSWORD } });
  expect(response.status()).toBe(201);
  const { token } = (await response.json()) as { token: string };
  await anon.dispose();
  const api = checked(
    await playwrightRequest.newContext({
      baseURL: baseURL(),
      extraHTTPHeaders: { Authorization: `Bearer ${token}` },
    }),
  );
  return { email, token, api };
}
