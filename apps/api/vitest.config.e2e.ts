import { defineConfig } from 'vitest/config';

/**
 * The real AppModule validates the essential configuration while the
 * configuration module starts, so the HTTP suite needs those values in place
 * before a test file imports the module.
 *
 * These are synthetic loopback fixtures, not hosted credentials: the suites
 * replace the database and Supabase providers with test doubles and never
 * reach a database or a Supabase project.
 */
export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    globals: true,
    isolate: false,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    env: {
      DATABASE_URL: 'postgresql://gymtrack_runtime:synthetic-local-fixture@127.0.0.1:1/postgres',
      SUPABASE_URL: 'http://127.0.0.1:1',
    },
  },
});
