import type { Environment } from './environment';

/** The helpdesk's dashboard (projects/helpdesk): in place of environments.ts, in the `helpdesk` configuration (project.json). */
export const project = 'Helpdesk';

export const external: boolean = true;

export const environments: Environment[] = [
  { name: 'local', url: 'http://localhost:10408' },
  { name: 'staging', url: 'https://admin.helpdesk.staging.company.com' },
  { name: 'production', url: 'https://admin.helpdesk.company.com', careful: true },
];
