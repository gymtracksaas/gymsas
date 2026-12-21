const page = /^\/(?:dashboard(?:\/(?:members|memberships|plans|roles|staff|sites|payments|caisse|deadlines|announcements)(?:\/[a-zA-Z0-9_-]+(?:\/edit)?)?)?|admin(?:\/(?:organizations|applications)(?:\/[a-zA-Z0-9_-]+)?)?)$/;

export function sessionReturnPath(input: string | null) {
  if (!input || input.length > 4096 || !page.test(input.split(/[?#]/, 1)[0])) return null;
  const url = new URL(input, "https://gymtrack.invalid");
  const query = new URLSearchParams();
  for (const key of ["organization", "site"]) {
    const value = url.searchParams.get(key);
    if (value && /^[a-zA-Z0-9_-]{1,64}$/.test(value)) query.set(key, value);
  }
  return url.pathname + (query.size ? "?" + query : "");
}

export function reauthenticationUrl() {
  const path = sessionReturnPath(window.location.pathname + window.location.search);
  return path ? "/login?reauth=1&resume=" + encodeURIComponent(path) : "/login?reauth=1";
}
