import { useEffect, useState } from 'react';

/** Whether the browser has taken over the page. Before that, a button does nothing: it is off. */
export function useReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready;
}
