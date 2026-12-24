import { APIRequestContext, expect, request as playwrightRequest } from '@playwright/test';
import type { UnobaseClient } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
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

/** It keeps the cookies it is given, and names its page as a browser does: Better Auth checks both together. */
export async function anonymousClient(): Promise<APIRequestContext> {
  return checked(
    await playwrightRequest.newContext({ baseURL: baseURL(), extraHTTPHeaders: { Origin: new URL(baseURL()).origin } }),
  );
}

/** Better Auth's client on an Unobase client's session, as an app makes it (docs/get-started/client.md). */
export const authClient = (client: UnobaseClient<any, any>) => createAuthClient(client.authOptions);

/** Signs up and stays logged in: the client keeps the session. */
export async function signupWith(client: UnobaseClient<any, any>, email = uniqueEmail()): Promise<string> {
  const { error } = await authClient(client).signUp.email({ email, password: PASSWORD, name: '' });
  expect(error).toBeNull();
  return email;
}

export async function loginWith(client: UnobaseClient<any, any>, email: string, password = PASSWORD): Promise<void> {
  const { error } = await authClient(client).signIn.email({ email, password });
  expect(error).toBeNull();
}

export async function signup(): Promise<TestUser> {
  const email = uniqueEmail();
  const anon = await anonymousClient();
  const response = await anon.post('/api/auth/sign-up/email', { data: { email, password: PASSWORD, name: '' } });
  expect(response.status()).toBe(200);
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
