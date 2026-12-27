import { useState } from 'react';

import { Form, type Written } from './form';

export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);

  async function sendLink({ email }: Written) {
    const { answered, authClient } = await import('./clients');
    await answered(authClient.requestPasswordReset({ email, redirectTo: '/reset-password' }));
    setSent(true);
  }

  return (
    <>
      <title>Forgot your password?</title>
      <h1>Forgot your password?</h1>
      {sent ? (
        <p role="status">If there is an account with this address, the link is on its way.</p>
      ) : (
        <Form button="Send me a link" send={sendLink}>
          <label>
            Email <input name="email" type="email" autoComplete="username" required />
          </label>
        </Form>
      )}
    </>
  );
}
