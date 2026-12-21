import test from 'node:test';
import assert from 'node:assert/strict';
import { hasExactHostname, isExactOrigin } from '../../apps/web/test-support/url-match.mjs';
import { vitestIncludePatterns } from '../dev/vitest-files.mjs';
import { escapeRegExp } from '../../tests/e2e/escape-regexp.ts';

test('URL matching requires the exact origin and hostname', () => {
  assert.equal(isExactOrigin('http://127.0.0.1:3000/dashboard', 'http://127.0.0.1:3000'), true);
  assert.equal(isExactOrigin('http://127.0.0.1:3000.evil.test/dashboard', 'http://127.0.0.1:3000'), false);
  assert.equal(isExactOrigin('http://127.0.0.1:30001/dashboard', 'http://127.0.0.1:3000'), false);
  assert.equal(isExactOrigin('not a url', 'http://127.0.0.1:3000'), false);
  assert.equal(hasExactHostname('https://eu.i.posthog.com/e/', 'eu.i.posthog.com'), true);
  assert.equal(hasExactHostname('https://eu.i.posthog.com.evil.test/e/', 'eu.i.posthog.com'), false);
  assert.equal(hasExactHostname('https://evil.test/eu.i.posthog.com', 'eu.i.posthog.com'), false);
  assert.equal(hasExactHostname('not a url', 'eu.i.posthog.com'), false);
});

test('regular-expression escaping treats input literally, including backslashes', () => {
  const email = 'owner+tag@example.test\\alias[1]';
  const pattern = new RegExp(escapeRegExp(email));
  assert.equal(pattern.test(`Application ${email} pending`), true);
  assert.equal(pattern.test('Application owner+tag@exampleXtest\\alias[1] pending'), false);
  assert.equal(escapeRegExp('a.b[c](d){e}*+?^$|\\'), 'a\\.b\\[c\\]\\(d\\)\\{e\\}\\*\\+\\?\\^\\$\\|\\\\');
});

test('Vitest include patterns normalize separators and escape glob metacharacters', () => {
  assert.deepEqual(
    vitestIncludePatterns(['C:\\repo\\tests\\a [literal] + {x}?!@b.test.mjs']),
    ['C:/repo/tests/a \\[literal\\] \\+ \\{x\\}\\?\\!\\@b.test.mjs'],
  );
});
