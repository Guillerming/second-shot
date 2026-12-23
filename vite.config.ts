import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5360, strictPort: true, open: false },
  build: { target: 'es2022' },
});
