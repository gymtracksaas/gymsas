import test from 'node:test';
import assert from 'node:assert/strict';
import { journeyEnvironment } from '../qa/journey-environment.mjs';

test('journeys preserve native prerequisites and exclude ambient credentials and injection', () => {
  assert.deepEqual(journeyEnvironment({ Path: 'native tools', SystemRoot: 'windows', TEMP: 'private temp', CI: 'true', GYMTRACK_TEST_PG_BIN: 'pg17', DATABASE_URL: 'secret', SUPABASE_SERVICE_ROLE_KEY: 'secret', NODE_OPTIONS: '--require injected', NEXT_PUBLIC_API_URL: 'hosted' }), { Path: 'native tools', SystemRoot: 'windows', TEMP: 'private temp', CI: 'true', GYMTRACK_TEST_PG_BIN: 'pg17' });
});
