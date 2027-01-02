import { useLoaderData } from '@tanstack/react-router';

/** The same user the server read for this page. */
export const useUser = () => useLoaderData({ from: '__root__' });
