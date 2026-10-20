/**
 * The one public operation of the Book a Demo surface.
 *
 * The public intake route and the Platform Admin review routes share the
 * `/demo-requests` path: `POST /demo-requests` is the anonymous submission and
 * `GET /demo-requests`, `GET /demo-requests/:id` and
 * `POST /demo-requests/:id/reject` are the Admin review routes. Public error
 * translation and the public body bound therefore have to name the operation,
 * not the path prefix, or an Admin 403/404/409 would be rewritten as a public
 * service failure.
 *
 * Express matches routes case-insensitively and ignores a single trailing
 * slash, so the same normalization applies here: `/DEMO-REQUESTS` and
 * `/demo-requests/` are the same public operation.
 */
export const DEMO_REQUEST_PUBLIC_PATH = '/demo-requests';

export function isPublicDemoIntakeRequest(request: {
  method?: string | undefined;
  path?: string | undefined;
}): boolean {
  if ((request.method ?? '').toUpperCase() !== 'POST') return false;
  const path = (request.path ?? '').toLowerCase();
  return path === DEMO_REQUEST_PUBLIC_PATH || path === `${DEMO_REQUEST_PUBLIC_PATH}/`;
}
