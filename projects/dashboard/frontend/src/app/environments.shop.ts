import type { Environment } from './environment';

/** The shop's dashboard (projects/shop): in place of environments.ts, in the `shop` configuration (project.json). */
export const project = 'Shop';

export const external: boolean = true;

export const environments: Environment[] = [
  { name: 'local', url: 'http://localhost:10308' },
  { name: 'staging', url: 'https://admin.shop.staging.company.com' },
  { name: 'production', url: 'https://admin.shop.company.com', careful: true },
];
