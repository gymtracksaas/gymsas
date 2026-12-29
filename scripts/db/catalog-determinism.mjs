
function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value !== null && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort((left, right) => left.localeCompare(right))) {
      Object.defineProperty(sorted, key, {
        value: canonicalJson(value[key]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return sorted;
  }
  return value;
}

export function canonicalCatalogText(bytes) {
  return JSON.stringify(canonicalJson(JSON.parse(Buffer.from(bytes).toString('utf8'))));
}

export function catalogMatchesRegenerated(committed, regenerated, { frozen }) {
  const committedBytes = Buffer.from(committed);
  const regeneratedBytes = Buffer.from(regenerated);
  if (committedBytes.equals(regeneratedBytes)) return true;
  if (!frozen) return false;
  try {
    return canonicalCatalogText(committedBytes) === canonicalCatalogText(regeneratedBytes);
  } catch {
    return false;
  }
}
