import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['test/*.integration.test.ts'],
    globalSetup: [
      fileURLToPath(
        new URL(
          './test/support/customer-postgres-global-setup.ts',
          import.meta.url,
        ),
      ),
    ],
    testTimeout: 15000,
    hookTimeout: 15000,
  },
});
