import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 10600,
    strictPort: true,
    // The backend, on the page's own address (docs/deploy/README.md).
    proxy: { '/api/auth': 'http://localhost:10601', '/rpc': 'http://localhost:10601' },
  },
  build: { outDir: '../../../dist/projects/react/frontend', emptyOutDir: true },
});
