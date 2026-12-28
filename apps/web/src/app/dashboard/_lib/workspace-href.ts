export function workspaceHref(path: string, organizationId: string, values: Record<string, string | number> = {}): string {
  const query = new URLSearchParams({ organization: organizationId });
  for (const [key, value] of Object.entries(values)) {
    if (value !== "") query.set(key, String(value));
  }
  return `${path}?${query}`;
}
