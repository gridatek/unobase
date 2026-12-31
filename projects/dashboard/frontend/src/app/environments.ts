/** The project and its environments: the only file to change in yours. Each one serves this dashboard at its own address. */
export const project = 'Dashboard';

export const environments: Environment[] = [
  { name: 'local', url: 'http://localhost:10700' },
  { name: 'staging', url: 'https://dashboard.staging.example.com' },
  { name: 'production', url: 'https://dashboard.example.com', careful: true },
];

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
