import { environments } from './environments';

export interface Environment {
  name: string;
  /** Where its dashboard is. */
  url: string;
  /** Its bar is red: what is done there is done to real users. */
  careful?: boolean;
}

/** The one this page is about. An address that nobody listed is careful too: it may be production. */
export const environment: Environment = environments.find(({ url }) => new URL(url).origin === location.origin) ?? {
  name: location.host,
  url: location.origin,
  careful: true,
};
