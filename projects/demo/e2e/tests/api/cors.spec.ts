import { expect, test } from '@playwright/test';

/**
 * A frontend on another origin (docs/deploy/README.md): the backend's CORS answers for the allowed origins, frontend.url's
 * (when not backend.url's) and those of cors-origins. Runs when E2E_CORS_ORIGIN names one of them (CI: the frontend's in
 * the S3 jobs, where the browser tests run on a separate origin; elsewhere one listed in cors-origins).
 */

const ALLOWED = process.env['E2E_CORS_ORIGIN'];
const OTHER = 'https://not-allowed.example.com';

test.skip(!ALLOWED, 'E2E_CORS_ORIGIN is not set');

test('preflight: 204 with methods and headers for an allowed origin, 403 otherwise', async ({ request }) => {
  const preflight = (origin: string) =>
    request.fetch('/api/rpc/hello', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });

  const ok = await preflight(ALLOWED!);
  expect(ok.status()).toBe(204);
  expect(ok.headers()['access-control-allow-origin']).toBe(ALLOWED);
  expect(ok.headers()['access-control-allow-credentials']).toBe('true');
  expect(ok.headers()['access-control-allow-methods']).toBe('GET, QUERY, POST, PUT, PATCH, DELETE');
  expect(ok.headers()['access-control-allow-headers']).toBe('Accept, Authorization, Content-Type, Idempotency-Key, If-None-Match, If-Range, Range, Tus-Resumable, Upload-Length, Upload-Metadata, Upload-Offset, X-Captcha-Response');

  const refused = await preflight(OTHER);
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toEqual({ error: 'forbidden', message: 'Origin not allowed' });
});

test('answers carry the CORS headers for an allowed origin, errors included', async ({ request }) => {
  const refused = await request.post('/api/rpc/list_my_projects', { headers: { Origin: ALLOWED! }, data: {} });
  expect(refused.status()).toBe(401);
  expect(refused.headers()['access-control-allow-origin']).toBe(ALLOWED);
  expect(refused.headers()['access-control-allow-credentials']).toBe('true');

  // Better Auth's endpoints too; and a login's token, for the clients that keep one, can be read by the page.
  const user = { email: `cors-${crypto.randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' };
  const login = await request.post('/api/auth/sign-up/email', { headers: { Origin: ALLOWED! }, data: user });
  expect(login.status()).toBe(200);
  expect(login.headers()['access-control-allow-origin']).toBe(ALLOWED);
  expect(login.headers()['access-control-expose-headers']).toContain('set-auth-token');

  const hello = await request.post('/api/rpc/hello', { headers: { Origin: ALLOWED! }, data: { name: 'cors' } });
  expect(hello.status()).toBe(200);
  expect(hello.headers()['access-control-allow-origin']).toBe(ALLOWED);
});

test('another origin gets no CORS headers, and the request itself is unchanged', async ({ request }) => {
  const hello = await request.post('/api/rpc/hello', { headers: { Origin: OTHER }, data: { name: 'cors' } });
  expect(hello.status()).toBe(200);
  expect(hello.headers()['access-control-allow-origin']).toBeUndefined();
});
