import { type SubmitEvent, useEffect, useState } from 'react';

export default function LoginPage() {
  // Until the browser has taken over the page, then while a login is checked.
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState('');
  useEffect(() => setBusy(false), []);

  async function logIn(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const { authClient } = await import('./clients');
      const { error } = await authClient.signIn.email({ email: String(form.get('email')), password: String(form.get('password')) });
      if (error) throw new Error(error.message);
      location.assign('/'); // a new page, which the server renders for who has logged in
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <title>Log in</title>
      <h1>Log in</h1>
      <form onSubmit={logIn}>
        <label>
          Email <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <button disabled={busy}>Log in</button>
        {problem && <p role="alert">{problem}</p>}
      </form>
    </>
  );
}
