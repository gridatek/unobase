import { expect, test } from '@playwright/test';

/** The openapi feature, in dev mode (docs/database/openapi.md): on the frontend's address, which forwards /api. */
test("the API documentation has this project's SQL functions and their types, and its plugins' endpoints", async ({ page, request }) => {
  const document = await request.get('/api/openapi.json');
  expect(document.status()).toBe(200);
  const { paths, components } = await document.json();
  expect(Object.keys(paths).filter((path) => path.startsWith('/api/rpc/'))).toEqual(
    expect.arrayContaining(['add_note', 'my_notes', 'add_organization_note', 'organization_notes'].map((name) => `/api/rpc/${name}`)),
  );
  expect(components.schemas['public.notes'].properties.note).toEqual({ type: 'string' });
  // Its Better Auth plugins'.
  expect(Object.keys(paths)).toEqual(expect.arrayContaining(['/api/auth/organization/create', '/api/auth/sign-in/username']));

  await page.goto('/api/docs');
  await expect(page.getByText('Adds a note of mine.')).toBeVisible();
  await expect(page.getByText('/api/auth/organization/create')).toBeVisible();
});
