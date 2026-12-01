import { check } from 'k6';
import http from 'k6/http';
import secrets from 'k6/secrets';

export const options = { thresholds: { checks: ['rate==1'] } };

export default async function () {
  const { url, status, body, location, bypassSecret } = JSON.parse('__GYMTRACK_TARGET__');
  const token = await secrets.get(bypassSecret);
  const response = http.get(url, {
    redirects: 0,
    timeout: '10s',
    headers: { 'x-vercel-protection-bypass': token },
  });

  check(response, {
    'expected HTTP status': (result) => result.status === status,
    ...(body ? { 'expected health response': (result) => new RegExp(body).test(result.body) } : {}),
    ...(location ? { 'redirects to Gymtrack sign-in': (result) => new RegExp(location).test(result.headers.Location ?? '') } : {}),
  });
}
