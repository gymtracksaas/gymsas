export const LOGOUT_REDIRECT_STATUS = 303;

export function logoutRedirectDestination(requestUrl: string): URL {
  return new URL("/", requestUrl);
}