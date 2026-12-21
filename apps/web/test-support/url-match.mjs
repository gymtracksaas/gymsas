export function isExactOrigin(value, origin) {
  try {
    const parsed = new URL(value);
    return parsed.origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

export function hasExactHostname(value, hostname) {
  try {
    return new URL(value).hostname === hostname;
  } catch {
    return false;
  }
}
