import { useRouteLoaderData } from 'react-router';

import type { loader } from './root';

/** Who is logged in, as the server read it for this page; undefined for a visitor. */
export const useUser = () => useRouteLoaderData<typeof loader>('root')?.user;
