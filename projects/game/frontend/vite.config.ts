import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 10800,
    strictPort: true,
    // The backend, on the app's own address; ws: its channels (docs/features/realtime.md, "Infrastructure").
    proxy: { '/api': { target: 'http://localhost:10801', ws: true } },
  },
  build: { outDir: '../../../dist/projects/game/frontend', emptyOutDir: true },
});
