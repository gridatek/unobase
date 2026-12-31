import type { IncomingMessage, ServerResponse } from 'node:http';

import { getRequestListener } from '@hono/node-server';
import { reactRouter } from '@react-router/dev/vite';
import { defineConfig, type Plugin } from 'vite';

/** In development too, server.ts answers: the API and the pages. Vite only has the browser's files. */
const server: Plugin = {
  name: 'server.ts',
  configureServer(vite) {
    const answer = async (request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void) => {
      try {
        const { app } = (await vite.ssrLoadModule('./server.ts')) as typeof import('./server');
        await getRequestListener(app.fetch)(request, response);
      } catch (error) {
        next(error);
      }
    };
    // Before Vite, which would send the file api/posts.ts for /api/posts.
    vite.middlewares.use((request, response, next) => (request.url?.startsWith('/api/') ? answer(request, response, next) : next()));
    return () => vite.middlewares.use(answer);
  },
};

export default defineConfig(({ command }) => ({
  plugins: [server, reactRouter()],
  environments: {
    ssr: {
      build: { rollupOptions: { input: './server.ts' } },
      resolve:
        command === 'build'
          ? { noExternal: true } // the packages too: the build needs only Node
          : { external: ['@unobase/admin', '@unobase/auth', '@unobase/core', '@unobase/email', '@unobase/hono', '@unobase/jobs'] }, // as Node finds them: TypeScript here, not compiled
    },
  },
}));
