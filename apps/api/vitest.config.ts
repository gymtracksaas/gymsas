import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    globals: true,
    isolate: false,
    root: './',
    include: ['**/*.spec.ts'],
  },
});
