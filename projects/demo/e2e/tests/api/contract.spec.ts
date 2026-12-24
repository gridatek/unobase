import { expect, test, type APIResponse } from '@playwright/test';
import { checkResponse } from '../contract';

/**
 * The checker itself (contract.ts), with made-up responses: it must accept what the spec describes and reject the
 * rest, or the other API tests would prove nothing. No backend involved.
 */

function response(status: number, body?: unknown, contentType = 'application/json'): APIResponse {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    status: () => status,
    headers: () => (body === undefined ? {} : { 'content-type': contentType }),
    json: async () => JSON.parse(text),
    body: async () => Buffer.from(text),
  } as unknown as APIResponse;
}

const USER = {
  id: '5f0c3e9e-8a5b-4c1e-9d2a-3b6f7e8a9c0d',
  email: 'a@example.com',
  emailVerified: false,
  name: '',
  image: null,
};
const SIGNED_IN = { redirect: false, token: 'a-token', user: USER };
const REFUSED = { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' };
const FILE = '/storage/files/5f0c3e9e-8a5b-4c1e-9d2a-3b6f7e8a9c0d';

test('accepts responses that follow the spec', async () => {
  await checkResponse('POST', '/api/auth/sign-in/email', response(200, SIGNED_IN));
  await checkResponse('POST', 'http://localhost:10100/api/auth/sign-in/email', response(401, REFUSED));
  await checkResponse('DELETE', FILE, response(204));
  await checkResponse('POST', '/rpc/anything', response(200, [1, 2, 3]));
  await checkResponse('GET', FILE, response(200, 'raw bytes', 'text/plain'));
  await checkResponse('GET', '/custom/project-stats', response(200, { projectCount: 3 }));
  await checkResponse(
    'GET',
    `/custom/projects/${USER.id}`,
    response(404, { error: 'not_found', message: 'No such project' }),
  );
  await checkResponse('GET', '/custom/whatever', response(404, { error: 'not_found', message: 'Not found' }));
  await checkResponse('GET', '/nowhere', response(404, { error: 'not_found', message: 'Not found' }));
  // Better Auth's other endpoints: described by its own documentation.
  await checkResponse('GET', '/api/auth/list-sessions', response(200, []));
});

test('rejects responses that break it', async () => {
  const rejects = (method: string, url: string, r: APIResponse, why: RegExp) =>
    expect(checkResponse(method, url, r)).rejects.toThrow(why);

  const LOGIN = '/api/auth/sign-in/email';
  await rejects('POST', LOGIN, response(401, { message: 1 }), /must be string/);
  await rejects('POST', LOGIN, response(200, { ...SIGNED_IN, user: { ...USER, id: 'not-a-uuid' } }), /match format "uuid"/);
  await rejects('POST', LOGIN, response(418, {}), /status 418 is not documented/);
  // The demo's own endpoints are checked too (projects/demo/backend/openapi.yaml).
  await rejects('GET', '/custom/project-stats', response(200, { projectCount: 'three' }), /must be integer/);
  await rejects('GET', '/custom/project-stats', response(200, { projectCount: 1, extra: 1 }), /additional properties/);
  await rejects('GET', '/custom/whatever', response(200, { free: 'form' }), /must answer 401 or 404/);
  await rejects('GET', '/storage/files', response(401, { status: 401, error: 'Unauthorized' }), /must/);
  await rejects('POST', LOGIN, response(200, SIGNED_IN, 'text/html'), /expected a JSON body/);
  await rejects('DELETE', FILE, response(204, { unexpected: true }), /expected no body/);
  await rejects('PUT', LOGIN, response(200, SIGNED_IN), /the spec has no PUT/);
  await rejects('GET', '/nowhere', response(200, 'index.html', 'text/html'), /must answer 401 or 404/);
});
