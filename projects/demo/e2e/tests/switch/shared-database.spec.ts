import { expect, request, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { baseURL, PASSWORD, uniqueEmail } from '../helpers';

/**
 * Both backends on one database and one storage (docs/backend-node.md, "Proving the two backends match").
 * CI runs this file three times on the same stack, switching the backend in between:
 *
 *   phase 1 (Java)  creates user A: a project and a file
 *   phase 2 (Node)  checks A (its session token, its password, its data, its file), then creates user B
 *   phase 3 (Java)  checks B, and A again
 *
 * E2E_SWITCH_PHASE selects the phase; E2E_SWITCH_STATE is the file passing the users from one phase to the next.
 * Only run when E2E_SWITCH_PHASE is set (playwright.config.ts).
 */

interface SharedUser {
  email: string;
  token: string;
  projectName: string;
  fileId: string;
  fileContent: string;
}

type State = Record<string, SharedUser>;

const phase = Number(process.env['E2E_SWITCH_PHASE']);
const stateFile = process.env['E2E_SWITCH_STATE'] ?? 'switch-state.json';

function readState(): State {
  return existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, 'utf8')) as State) : {};
}

function saveUser(name: string, user: SharedUser): void {
  writeFileSync(stateFile, JSON.stringify({ ...readState(), [name]: user }, null, 2));
}

async function api(token?: string) {
  return request.newContext({
    baseURL: baseURL(),
    extraHTTPHeaders: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

/** Creates a user with a project and a file, through the backend running now. */
async function createUser(name: string): Promise<void> {
  const email = uniqueEmail();
  const anon = await api();
  const signup = await anon.post('/auth/signup', { data: { email, password: PASSWORD } });
  expect(signup.status()).toBe(201);
  const { token } = (await signup.json()) as { token: string };
  await anon.dispose();

  const user = await api(token);
  const projectName = `shared-${randomUUID()}`;
  expect((await user.post('/rpc/create_project', { data: { project_name: projectName } })).status()).toBe(200);

  const fileContent = `written by phase ${phase} (${randomUUID()})`;
  const upload = await user.post('/storage/files', {
    multipart: { file: { name: 'shared.txt', mimeType: 'text/plain', buffer: Buffer.from(fileContent) } },
  });
  expect(upload.status()).toBe(201);
  const { id: fileId } = (await upload.json()) as { id: string };
  await user.dispose();

  saveUser(name, { email, token, projectName, fileId, fileContent });
}

/** Checks, through the backend running now, a user created by the other backend. */
async function checkUser(name: string): Promise<void> {
  const shared = readState()[name];
  expect(shared, `user ${name} from an earlier phase`).toBeTruthy();
  const { email, token, projectName, fileId, fileContent } = shared!;

  // The session made by the other backend is valid here (same token format and hash).
  const withToken = await api(token);
  const me = await withToken.get('/auth/me');
  expect(me.status()).toBe(200);
  expect((await me.json()).email).toBe(email);

  // The password hash written by the other backend is accepted here.
  const anon = await api();
  const login = await anon.post('/auth/login', { data: { email, password: PASSWORD } });
  expect(login.status()).toBe(200);
  await anon.dispose();

  // Same data, same row-level security.
  const projects = (await (await withToken.post('/rpc/list_my_projects', { data: {} })).json()) as { name: string }[];
  expect(projects.map((p) => p.name)).toEqual([projectName]);
  const stats = await withToken.get('/custom/project-stats');
  expect(await stats.json()).toEqual({ projectCount: 1 });

  // Same file storage.
  const files = (await (await withToken.get('/storage/files')).json()) as { id: string }[];
  expect(files.map((f) => f.id)).toEqual([fileId]);
  const download = await withToken.get(`/storage/files/${fileId}`);
  expect(download.status()).toBe(200);
  expect(await download.text()).toBe(fileContent);
  await withToken.dispose();
}

test.describe.configure({ mode: 'serial' });

test(`phase ${phase}`, async () => {
  switch (phase) {
    case 1:
      await createUser('a');
      break;
    case 2:
      await checkUser('a');
      await createUser('b');
      break;
    case 3:
      await checkUser('b');
      await checkUser('a');
      break;
    default:
      throw new Error(`E2E_SWITCH_PHASE must be 1, 2 or 3, got: ${process.env['E2E_SWITCH_PHASE']}`);
  }
});
