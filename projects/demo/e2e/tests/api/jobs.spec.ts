import { expect, test } from '@playwright/test';
import { signup } from '../helpers';

/**
 * Background jobs (docs/features/jobs.md): creating a project enqueues summarize_project, a SQL handler run by the backend
 * after the request, as the project's owner. The code handler (announce_project) logs a line, checked by CI.
 */

test("a new project's summary is filled in the background, as its owner", async () => {
  const user = await signup();
  const created = await user.api.post('/api/rpc/create_project', { data: { project_name: 'Background job' } });
  expect(created.status()).toBe(200);
  const project = (await created.json()) as { id: string; summary: string | null };
  expect(project.summary).toBeNull(); // not yet: the job runs after the request

  await expect(async () => {
    const list = (await (await user.api.post('/api/rpc/list_my_projects', { data: {} })).json()) as {
      id: string;
      summary: string | null;
    }[];
    expect(list.find((p) => p.id === project.id)?.summary).toMatch(
      /^"Background job", created on \d{4}-\d\d-\d\d at \d\d:\d\d UTC by you\.$/,
    );
  }).toPass({ timeout: 15_000 });
});
