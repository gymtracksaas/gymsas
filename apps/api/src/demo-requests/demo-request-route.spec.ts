import { describe, expect, it } from 'vitest';

import { isPublicDemoIntakeRequest } from './demo-request-route.js';

describe('isPublicDemoIntakeRequest', () => {
  it('matches the anonymous intake operation', () => {
    expect(
      isPublicDemoIntakeRequest({ method: 'POST', path: '/demo-requests' }),
    ).toBe(true);
  });

  it('matches the spellings Express routes the same way', () => {
    // Express matches routes case-insensitively and ignores a trailing slash.
    expect(
      isPublicDemoIntakeRequest({ method: 'post', path: '/DEMO-REQUESTS' }),
    ).toBe(true);
    expect(
      isPublicDemoIntakeRequest({ method: 'POST', path: '/demo-requests/' }),
    ).toBe(true);
  });

  it('leaves the Platform Admin review routes to the stock filter', () => {
    expect(
      isPublicDemoIntakeRequest({ method: 'GET', path: '/demo-requests' }),
    ).toBe(false);
    expect(
      isPublicDemoIntakeRequest({
        method: 'GET',
        path: '/demo-requests/2b1f0f0a-0000-4000-8000-000000000001',
      }),
    ).toBe(false);
    expect(
      isPublicDemoIntakeRequest({
        method: 'POST',
        path: '/demo-requests/2b1f0f0a-0000-4000-8000-000000000001/reject',
      }),
    ).toBe(false);
  });

  it('leaves every other route untouched', () => {
    expect(
      isPublicDemoIntakeRequest({ method: 'POST', path: '/members' }),
    ).toBe(false);
    expect(isPublicDemoIntakeRequest({})).toBe(false);
  });
});
