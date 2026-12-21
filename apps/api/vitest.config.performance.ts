import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    fileParallelism: false,
    globals: true,
    include: ['test/performance/*.perf.ts'],
    testTimeout: 900_000,
    hookTimeout: 120_000,
  },
});
