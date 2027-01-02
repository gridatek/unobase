import { appendResponseHeader, getRequest } from '@tanstack/react-start/server';

import { api } from '../api';

/** Read in process with the visitor's cookies and pass any renewed session back on the page. */
export async function readApi(path: string) {
  const { url, headers, signal } = getRequest();
  const response = await api.fetch(new Request(new URL(path, url), { headers, signal }));
  for (const cookie of response.headers.getSetCookie()) appendResponseHeader('set-cookie', cookie);
  return response;
}
