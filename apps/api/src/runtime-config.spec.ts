import { corsOriginsFrom, defaultApiPort, isCorsOriginAllowed } from './runtime-config.js';

describe('runtime configuration', () => {
  it('uses a non-conflicting API port and permits the local web origin by default', () => {
    expect(defaultApiPort).toBe(3001);
    expect(isCorsOriginAllowed('http://localhost:3000', corsOriginsFrom(undefined))).toBe(true);
  });

  it('allows only explicitly configured origins', () => {
    const allowed = corsOriginsFrom('https://preview.example.test, https://dev.example.test');

    expect(isCorsOriginAllowed('https://preview.example.test', allowed)).toBe(true);
    expect(isCorsOriginAllowed('https://attacker.example', allowed)).toBe(false);
  });

  it('rejects wildcard origins', () => {
    expect(() => corsOriginsFrom('*')).toThrow(/exact origins/);
  });
});
