import { Link, useNavigate, useLocation } from '@tanstack/react-router';

import { Form, type Written } from './form';

/** Where the email's link leads: with a token, or without one when the link is no longer good. */
export default function ResetPasswordPage() {
  const token = new URLSearchParams(useLocation().searchStr).get('token');
  const navigate = useNavigate();

  async function save({ newPassword }: Written) {
    const { answered, authClient } = await import('./clients');
    await answered(authClient.resetPassword({ token: token!, newPassword }));
    await navigate({ to: '/login' });
  }

  return (
    <>
      <title>A new password</title>
      <h1>A new password</h1>
      {token ? (
        <Form button="Save" send={save}>
          <label>
            New password <input name="newPassword" type="password" autoComplete="new-password" minLength={8} required />
          </label>
        </Form>
      ) : (
        <p role="alert">
          This link is too old, or was used already. <Link to="/forgot-password">Ask for another one.</Link>
        </p>
      )}
    </>
  );
}
