import { check, fail } from 'k6';
import http from 'k6/http';
import secrets from 'k6/secrets';

export default async function () {
  const { url, status, body, location, bypassSecret, probeSecret } = JSON.parse('__GYMTRACK_TARGET__');
  const headers = {};
  if (bypassSecret) headers['x-vercel-protection-bypass'] = await secrets.get(bypassSecret);
  if (probeSecret) headers['x-gymtrack-auth-probe'] = await secrets.get(probeSecret);
  const response = http.get(url, {
    redirects: 0,
    timeout: '10s',
    headers,
  });

  const passed = check(response, {
    'expected HTTP status': (result) => result.status === status,
    ...(body ? { 'expected health response': (result) => new RegExp(body).test(result.body) } : {}),
    ...(location ? { 'redirects to Gymtrack sign-in': (result) => new RegExp(location).test(result.headers.Location ?? '') } : {}),
  });
  if (!passed) fail('Gymtrack endpoint did not return the expected response.');
}
