import { RUNTIME_DATABASE_CLIENT_OPTIONS } from './database.service.js';

describe('RUNTIME_DATABASE_CLIENT_OPTIONS', () => {
  it('allows four concurrent connections per Fluid Compute instance', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.max).toBe(4);
  });

  it('keeps prepared statements disabled for the pooler', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.prepare).toBe(false);
  });

  it('caps pooler connection attempts at ten seconds', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.connect_timeout).toBe(10);
  });

  it('keeps idle pooler connections warm for 25 seconds', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.idle_timeout).toBe(25);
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