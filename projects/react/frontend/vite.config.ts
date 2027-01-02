import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    tanstackStart({ spa: { enabled: true, prerender: { outputPath: '/index.html' } } }),
    react(),
    tailwindcss(),
  ],
  server: {
    port: 10600,
    strictPort: true,
    // The backend, on the page's own address (docs/deploy/README.md).
    proxy: { '/api': 'http://localhost:10601' },
  },
  build: { outDir: '../../../dist/projects/react/frontend', emptyOutDir: true },
});
