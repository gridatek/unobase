import { expect, test } from '@playwright/test';
import { signup } from '../helpers';
import { inbox, mailpitUrl } from '../mailpit';

/**
 * Email (docs/features/email.md): creating a project sends its owner an email from SQL (ub.send_email_to_user in
 * db/functions/R__2_080_project_jobs.sql), as a background job the backend sends over SMTP, to Mailpit.
 */
test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');

test('creating a project emails its owner, from SQL through a background job', async () => {
  const user = await signup();
  const created = await user.api.post('/api/rpc/create_project', { data: { project_name: 'Mailed' } });
  expect(created.status()).toBe(200);

  // The signup sent the verification email too.
  const email = (await inbox(user.email, 2)).find((e) => e.subject.startsWith('Your project'));
  expect(email!.subject).toBe('Your project "Mailed" is ready');
  expect(email!.from).toBe('Unobase Demo <no-reply@demo.localhost>');
  expect(email!.text).toContain('Your project "Mailed" was created.');
});
