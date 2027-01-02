import type { Environment } from './environment';

/** The project and its environments: the only file to change in yours. Each one serves this dashboard at its own address. */
export const project = 'Dashboard';

/** Whether its users log in on the company's login server (external mode, docs/auth/external-auth.md), not in the project. */
export const external: boolean = false;

export const environments: Environment[] = [
  { name: 'local', url: 'http://localhost:10700' },
  { name: 'staging', url: 'https://dashboard.staging.example.com' },
  { name: 'production', url: 'https://dashboard.example.com', careful: true },
];
