import { Form, type Written } from './form';

async function signUp({ name, email, password }: Written) {
  const { answered, authClient } = await import('./clients');
  await answered(authClient.signUp.email({ name, email, password }));
  location.assign('/'); // logged in: a new page, which the server renders for them
}

export default function SignupPage() {
  return (
    <>
      <title>Make an account</title>
      <h1>Make an account</h1>
      <Form button="Make an account" send={signUp}>
        <label>
          Name <input name="name" autoComplete="name" required />
        </label>
        <label>
          Email <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password <input name="password" type="password" autoComplete="new-password" minLength={8} required />
        </label>
      </Form>
    </>
  );
}
