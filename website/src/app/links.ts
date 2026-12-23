/** Where the site's links go: its own pages (routes), and GitHub and npm. */
export const GITHUB = 'https://github.com/gridatek/unobase';
export const NPM = 'https://www.npmjs.com/org/unobase';

/** A doc's page: `docs('deploy/hosted-postgres')` for docs/deploy/hosted-postgres.md. */
export const docs = (path: string): string => `/docs/${path}`;

export const LINKS = {
  getStarted: docs('quick-start'),
  docs: '/docs',
  deploy: docs('deploy'),
  contributing: docs('contributing/repository'),
  github: GITHUB,
  shop: `${GITHUB}/tree/main/projects/shop`,
  npm: NPM,
};
