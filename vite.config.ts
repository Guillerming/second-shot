import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths: the packaged app loads index.html straight from disk.
  base: './',
  server: { port: 5360, strictPort: true, open: false },
  build: { target: 'es2022' },
});
