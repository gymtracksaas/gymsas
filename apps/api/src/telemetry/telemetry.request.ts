export type RequestRouteShape = {
  baseUrl?: string;
  route?: { path?: unknown };
};

const knownMethods = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

const maxRouteTemplateLength = 120;

export function routeTemplateFor(request: RequestRouteShape): string {
  const routePath = Array.isArray(request.route?.path)
    ? request.route.path[0]
    : request.route?.path;
  if (typeof routePath !== 'string' || !routePath.startsWith('/')) {
    return 'unmatched';
  }
  const template = `${request.baseUrl ?? ''}${routePath}`;
  return template.length <= maxRouteTemplateLength ? template : 'unmatched';
}

export function httpMethodFor(method: string | undefined): string {
  if (!method) return 'OTHER';
  const normalized = method.toUpperCase();
  return knownMethods.has(normalized) ? normalized : 'OTHER';
}

export function statusClassFor(status: number | undefined): string {
  if (typeof status !== 'number' || !Number.isInteger(status)) return 'unknown';
  if (status < 100 || status > 599) return 'unknown';
  return `${Math.floor(status / 100)}xx`;
}
