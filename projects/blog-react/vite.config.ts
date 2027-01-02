import { getRequestListener } from '@hono/node-server';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, isRunnableDevEnvironment, type Plugin } from 'vite';

// Handle API requests before Vite resolves /api/posts to the source file api/posts.ts.
const apiRoutes: Plugin = {
  name: 'blog-api',
  configureServer(vite) {
    vite.middlewares.use(async (request, response, next) => {
      if (!request.url?.startsWith('/api/')) return next();
      try {
        const { ssr } = vite.environments;
        if (!isRunnableDevEnvironment(ssr)) return next();
        const { api } = (await ssr.runner.import('/api/index.ts')) as typeof import('./api');
        await getRequestListener(api.fetch)(request, response);
      } catch (error) {
        next(error);
      }
    });
  },
};

export default defineConfig(({ command }) => ({
  plugins: [apiRoutes, tanstackStart({ srcDirectory: 'app', server: { entry: '../server.ts' } }), react()],
  build: { outDir: 'build' },
  environments: {
    ssr: {
      build: { rolldownOptions: { output: { entryFileNames: 'index.js' } } },
      resolve: command === 'build'
        ? { noExternal: true } // The deployed folder includes the packages.
        : { external: ['@unobase/admin', '@unobase/auth', '@unobase/core', '@unobase/email', '@unobase/hono', '@unobase/jobs'] },
    },
  },
}));
