export const SESSION_REVISION_COOKIE = "gymtrack-session-revision";

export function currentSessionRevision(): string | null {
  return document.cookie.split(";").map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${SESSION_REVISION_COOKIE}=`))
    ?.slice(SESSION_REVISION_COOKIE.length + 1) ?? null;
}
