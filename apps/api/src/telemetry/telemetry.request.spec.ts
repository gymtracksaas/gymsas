import {
  createInstanceStart,
  httpMethodFor,
  requestKindFor,
  routeTemplateFor,
  statusClassFor,
} from './telemetry.request.js';

describe('telemetry request attributes', () => {
  it.each([
    '/health',
    '/health/',
    '/health?probe=1',
    '/health/database',
    '/health/database/',
    '/health/database?probe=1',
    '/v1/health',
    '/v1/health/database?probe=1',
  ])('classifies health probe %j as health', (path) => {
    expect(requestKindFor(path)).toBe('health');
  });

  it.each([
    '/healthcheck',
    '/health/database/deeper',
    '/members/health',
    '/v1/health/other?probe=1',
    undefined,
    42,
  ])('classifies %j as an application request', (path) => {
    expect(requestKindFor(path)).toBe('application');
  });

  it('resolves the Express route template with its base path', () => {
    expect(
      routeTemplateFor({ baseUrl: '/v1', route: { path: '/memberships/:id' } }),
    ).toBe('/v1/memberships/:id');
    expect(routeTemplateFor({ route: { path: ['/members', '/members/:id'] } })).toBe(
      '/members',
    );
  });

  it('falls back to a bounded value and never echoes the raw path', () => {
    const unmatched = routeTemplateFor({});
    expect(unmatched).toBe('unmatched');
    expect(routeTemplateFor({ route: { path: 'members' } })).toBe('unmatched');
    expect(routeTemplateFor({ route: { path: [42, '/members'] } })).toBe('unmatched');
    expect(
      routeTemplateFor({ route: { path: `/${'x'.repeat(200)}` } }),
    ).toBe('unmatched');
  });

  it('bounds HTTP methods to the known set', () => {
    expect(httpMethodFor('get')).toBe('GET');
    expect(httpMethodFor('OPTIONS')).toBe('OPTIONS');
    expect(httpMethodFor('BREW')).toBe('OTHER');
    expect(httpMethodFor(undefined)).toBe('OTHER');
  });

  it('classifies statuses into bounded classes', () => {
    expect(statusClassFor(200)).toBe('2xx');
    expect(statusClassFor(404)).toBe('4xx');
    expect(statusClassFor(503)).toBe('5xx');
    expect(statusClassFor(99)).toBe('unknown');
    expect(statusClassFor(undefined)).toBe('unknown');
    expect(statusClassFor(200.5)).toBe('unknown');
  });

  it('reports a bounded startup time once per instance', () => {
    const late = createInstanceStart(() => 9_999_999);
    expect(late.observeRequest()).toEqual({ instance_first_request: true, instance_startup_ms: 600_000 });
    expect(late.observeRequest()).toEqual({ instance_first_request: false });

    const uptimes = [812.4, 50_000];
    const ready = createInstanceStart(() => uptimes.shift() ?? 0);
    ready.markReady();
    ready.markReady();
    expect(ready.observeRequest()).toEqual({ instance_first_request: true, instance_startup_ms: 812 });
  });
});
