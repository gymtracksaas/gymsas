import { describe, expect, it } from 'vitest';

import {
  demoRequestConfig,
  normalizeClientIp,
  resolveDemoRequestClientAddress,
  UNKNOWN_CLIENT_ADDRESS,
} from './demo-requests.client-address.js';

const noSecret = demoRequestConfig({ relaySecret: '', trustedProxyHops: '0' });
const oneHop = demoRequestConfig({ relaySecret: '', trustedProxyHops: '1' });
const twoHops = demoRequestConfig({ relaySecret: '', trustedProxyHops: '2' });
const relay = demoRequestConfig({
  relaySecret: 'relay-secret',
  trustedProxyHops: '0',
});

describe('demoRequestConfig', () => {
  it('defaults to one trusted hop only on Vercel', () => {
    expect(demoRequestConfig({ isVercel: true }).trustedProxyHops).toBe(1);
    expect(demoRequestConfig({ isVercel: false }).trustedProxyHops).toBe(0);
  });

  it('falls back to zero hops for invalid configuration', () => {
    for (const value of ['-1', 'abc', '99', '1.5']) {
      expect(demoRequestConfig({ trustedProxyHops: value }).trustedProxyHops).toBe(0);
    }
  });

  it('normalizes a blank relay secret to null', () => {
    expect(demoRequestConfig({ relaySecret: '   ' }).relaySecret).toBeNull();
    expect(demoRequestConfig({ relaySecret: ' s ' }).relaySecret).toBe('s');
  });
});

describe('normalizeClientIp', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['203.0.113.7:44321', '203.0.113.7'],
    ['203.0.113.7:65535', '203.0.113.7'],
    ['[2001:DB8::1]:44321', '2001:db8::1'],
    ['[2001:DB8::1]:65535', '2001:db8::1'],
    ['2001:DB8::1', '2001:db8::1'],
    ['::ffff:198.51.100.9', '198.51.100.9'],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeClientIp(input)).toBe(expected);
  });

  it.each([
    [''],
    ['   '],
    ['not-an-ip'],
    ['999.1.1.1'],
    ['example.com'],
    ['203.0.113.7:notaport'],
    ['203.0.113.7:65536'],
    ['203.0.113.7:99999'],
    ['[2001:db8::1]garbage'],
    ['[2001:db8::1]:'],
    ['[2001:db8::1]:65536'],
    ['[2001:db8::1]:999999'],
    ['[2001:db8::1'],
  ])('rejects %j', (input) => {
    expect(normalizeClientIp(input)).toBeUndefined();
  });
});

describe('resolveDemoRequestClientAddress', () => {
  it('uses the socket address when header trust is disabled', () => {
    expect(
      resolveDemoRequestClientAddress({
        headers: { 'x-forwarded-for': '203.0.113.7' },
        socketAddress: '127.0.0.1',
        config: noSecret,
      }),
    ).toBe('127.0.0.1');
  });

  it('uses the rightmost entry for one trusted proxy', () => {
    expect(
      resolveDemoRequestClientAddress({
        headers: {
          'x-forwarded-for': '1.2.3.4, 10.0.0.1, 203.0.113.7',
        },
        socketAddress: '127.0.0.1',
        config: oneHop,
      }),
    ).toBe('203.0.113.7');
  });

  it('counts two hops from the right and never trusts a spoofed left entry', () => {
    expect(
      resolveDemoRequestClientAddress({
        headers: { 'x-forwarded-for': '9.9.9.9, 203.0.113.7, 10.0.0.1' },
        socketAddress: '127.0.0.1',
        config: twoHops,
      }),
    ).toBe('203.0.113.7');
  });

  it.each([
    ['x-forwarded-for', undefined],
    ['x-forwarded-for', ''],
    ['x-forwarded-for', 'not-an-ip'],
  ])('fails closed to the shared unknown bucket for %j', (_name, value) => {
    expect(
      resolveDemoRequestClientAddress({
        headers: { 'x-forwarded-for': value },
        socketAddress: '127.0.0.1',
        config: oneHop,
      }),
    ).toBe(UNKNOWN_CLIENT_ADDRESS);
  });

  it('fails closed when the chain is shorter than the trusted hop count', () => {
    expect(
      resolveDemoRequestClientAddress({
        headers: { 'x-forwarded-for': '203.0.113.7' },
        socketAddress: '127.0.0.1',
        config: twoHops,
      }),
    ).toBe(UNKNOWN_CLIENT_ADDRESS);
  });

  it('fails closed when any forwarded element is not an address', () => {
    for (const value of [
      '198.51.100.66,not-an-ip',
      'not-an-ip,203.0.113.7',
      '198.51.100.66,example.com',
    ]) {
      expect(
        resolveDemoRequestClientAddress({
          headers: { 'x-forwarded-for': value },
          socketAddress: '127.0.0.1',
          config: twoHops,
        }),
      ).toBe(UNKNOWN_CLIENT_ADDRESS);
    }
  });

  it('fails closed when the forwarded chain contains an empty element', () => {
    for (const value of ['198.51.100.66,,203.0.113.1', ',203.0.113.1', '203.0.113.1,', ' , ']) {
      expect(
        resolveDemoRequestClientAddress({
          headers: { 'x-forwarded-for': value },
          socketAddress: '127.0.0.1',
          config: twoHops,
        }),
      ).toBe(UNKNOWN_CLIENT_ADDRESS);
    }
  });

  it('trusts the relayed visitor address only with the matching secret', () => {
    const headers = {
      'x-gymtrack-demo-relay-secret': 'relay-secret',
      'x-gymtrack-demo-client-address': '198.51.100.9',
      'x-forwarded-for': '203.0.113.7',
    };
    expect(
      resolveDemoRequestClientAddress({ headers, socketAddress: '127.0.0.1', config: relay }),
    ).toBe('198.51.100.9');
  });

  it('ignores a forged relay header and falls back to the configured proxy trust', () => {
    const headers = {
      'x-gymtrack-demo-relay-secret': 'guessed',
      'x-gymtrack-demo-client-address': '198.51.100.9',
      'x-forwarded-for': '203.0.113.7',
    };
    expect(
      resolveDemoRequestClientAddress({
        headers,
        socketAddress: '127.0.0.1',
        config: demoRequestConfig({ relaySecret: 'relay-secret', trustedProxyHops: '1' }),
      }),
    ).toBe('203.0.113.7');
  });

  it('uses the socket peer when relay and proxy trust are both unavailable', () => {
    const headers = {
      'x-gymtrack-demo-relay-secret': 'guessed',
      'x-gymtrack-demo-client-address': '198.51.100.9',
    };
    expect(
      resolveDemoRequestClientAddress({ headers, socketAddress: '127.0.0.1', config: relay }),
    ).toBe('127.0.0.1');
  });

  it('uses the shared unknown bucket when a trusted relay omits a usable address', () => {
    expect(
      resolveDemoRequestClientAddress({
        headers: {
          'x-gymtrack-demo-relay-secret': 'relay-secret',
          'x-gymtrack-demo-client-address': 'not-an-ip',
        },
        socketAddress: '127.0.0.1',
        config: relay,
      }),
    ).toBe(UNKNOWN_CLIENT_ADDRESS);
  });
});
