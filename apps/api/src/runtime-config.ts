export const defaultApiPort = 3001;
export const defaultCorsOrigins = ['http://localhost:3000'];

export function corsOriginsFrom(value: string | undefined): Set<string> {
  const configured = value?.split(',').map((origin) => origin.trim()).filter(Boolean);
  const origins = configured?.length ? configured : defaultCorsOrigins;
  if (origins.includes('*')) {
    throw new Error('CORS_ALLOWED_ORIGINS must list exact origins; wildcard origins are not allowed.');
  }
  return new Set(origins);
}

export function isCorsOriginAllowed(origin: string | undefined, allowed: Set<string>): boolean {
  return origin === undefined || allowed.has(origin);
}
