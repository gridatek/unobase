import { Link } from '@tanstack/react-router';

import { Form, type Written } from './form';

async function logIn({ email, password }: Written) {
  const { answered, authClient } = await import('./clients');
  await answered(authClient.signIn.email({ email, password }));
  location.assign('/'); // a new page, which the server renders for who has logged in
}

export default function LoginPage() {
  return (
    <>
      <title>Log in</title>
      <h1>Log in</h1>
      <Form button="Log in" send={logIn}>
        <label>
          Email <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password <input name="password" type="password" autoComplete="current-password" required />
        </label>
      </Form>
      <p>
        <Link to="/signup">Make an account</Link> or <Link to="/forgot-password">Forgot your password?</Link>
      </p>
    </>
  );
}
