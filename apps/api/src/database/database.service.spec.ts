import { RUNTIME_DATABASE_CLIENT_OPTIONS } from './database.service.js';

/**
 * Runtime Postgres.js pool limits.
 *
 * DEV failure this guards against:
 *   PostgresError: (EMAXCONNSESSION) max clients reached in session mode
 *   max clients are limited to pool_size: 15
 *
 * The API runs on Vercel, so each serverless instance builds its own pool, while
 * the database is reached through the Supabase session-mode pooler where the
 * project-wide `pool_size` is shared. If each instance can hold several sessions,
 * instance parallelism multiplies past the pool and every request fails. These
 * tests pin the limits so the regression cannot be reintroduced silently.
 */
describe('RUNTIME_DATABASE_CLIENT_OPTIONS', () => {
  it('holds at most one session per instance', () => {
    // The load-bearing limit. The library default is 10, which let a single warm
    // instance consume most of the 15-connection pool on its own.
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.max).toBe(1);
  });

  it('keeps prepared statements disabled for the pooler', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.prepare).toBe(false);
  });

  it('bounds connect attempts instead of hanging on a saturated pooler', () => {
    const { connect_timeout: connectTimeout } = RUNTIME_DATABASE_CLIENT_OPTIONS;

    expect(Number.isFinite(connectTimeout)).toBe(true);
    expect(connectTimeout).toBeGreaterThan(0);
    expect(connectTimeout).toBeLessThanOrEqual(30);
  });

  it('releases an idle session promptly so a warm instance does not pin the pool', () => {
    const { idle_timeout: idleTimeout } = RUNTIME_DATABASE_CLIENT_OPTIONS;

    expect(Number.isFinite(idleTimeout)).toBe(true);
    expect(idleTimeout).toBeGreaterThan(0);
    // Long enough not to thrash on a quick request sequence, short enough that a
    // warm instance stops holding a pooled session between visits.
    expect(idleTimeout).toBeLessThanOrEqual(30);
  });

  it('is frozen so no caller can widen the runtime pool at runtime', () => {
    expect(Object.isFrozen(RUNTIME_DATABASE_CLIENT_OPTIONS)).toBe(true);
  });

  it('does not pin its own ssl option or any credential in application code', () => {
    // The verified DATABASE_URL already carries sslmode. Forcing ssl here would
    // change tested connection semantics and could contradict the URL.
    expect(Object.keys(RUNTIME_DATABASE_CLIENT_OPTIONS).sort()).toEqual([
      'connect_timeout',
      'idle_timeout',
      'max',
      'prepare',
    ]);
    expect('ssl' in RUNTIME_DATABASE_CLIENT_OPTIONS).toBe(false);
  });
});