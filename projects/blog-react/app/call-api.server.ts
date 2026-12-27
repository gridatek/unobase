import { data } from 'react-router';

import { api } from '../api';

/** The API, in the same process, as whoever asks for the page: their cookies go with it. */
export async function callApi<T>({ url, headers, signal }: Request, path: string): Promise<T> {
  const response = await api.fetch(new Request(new URL(path, url), { headers, signal }));
  // The page answers the same status (root.tsx, ErrorBoundary).
  if (!response.ok) throw data(null, { status: response.status });
  return response.json();
}
