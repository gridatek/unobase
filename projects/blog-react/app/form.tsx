import { type ReactNode, type SubmitEvent, useState } from 'react';

import { useReady } from './use-ready';

/** What was written, by the names of the fields. */
export type Written = Record<string, string>;

/** A form: `send` gets what was written, and the message of what it throws is shown. */
export function Form({ button, send, children }: { button: string; send: (written: Written) => Promise<unknown>; children: ReactNode }) {
  const ready = useReady();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const written = Object.fromEntries(new FormData(event.currentTarget)) as Written;
    setBusy(true);
    try {
      await send(written);
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      {children}
      <button disabled={!ready || busy}>{button}</button>
      {problem && <p role="alert">{problem}</p>}
    </form>
  );
}
