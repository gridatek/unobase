/** Where the site's links go. The docs are on GitHub until the site renders them. */
export const GITHUB = 'https://github.com/klagrida/unobase';
export const NPM = 'https://www.npmjs.com/org/unobase';

export const docs = (path: string): string => `${GITHUB}/blob/main/docs/${path}`;

export const LINKS = {
  getStarted: `${GITHUB}#quick-start`,
  docs: docs('README.md'),
  deploy: docs('deploy/README.md'),
  contributing: docs('contributing/repository.md'),
  github: GITHUB,
  npm: NPM,
};
