import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['test/*.integration.test.ts'],
    testTimeout: 15000,
    hookTimeout: 15000,
  },
});
