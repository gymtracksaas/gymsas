export function overviewSections(text: string): Record<string, unknown> {
  const lines = text.trim().split('\n').filter(Boolean);
  return Object.assign({}, ...lines.map((line) => JSON.parse(line)));
}
