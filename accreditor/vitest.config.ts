import { defineConfig } from 'vitest/config';

// Own config so vitest doesn't walk up to the root vite.config.ts, which
// imports `vite` from the root package's node_modules (absent when this
// package is installed and tested on its own, as CI does).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
  },
});
