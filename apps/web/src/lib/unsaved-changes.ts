export interface EnteredField {
  name: string;
  type: string;
  value: string;
  checked?: boolean;
}

export type EnteredValues = ReadonlyMap<string, string>;

const NOT_ENTERED = new Set(["hidden", "submit", "button", "reset", "image"]);

export function enteredValues(fields: Iterable<EnteredField>): EnteredValues {
  const values = new Map<string, string>();
  for (const field of fields) {
    if (!field.name || NOT_ENTERED.has(field.type)) continue;
    if (field.type === "checkbox" || field.type === "radio") values.set(JSON.stringify([field.name, field.value]), field.checked ? "on" : "");
    else values.set(field.name, field.value);
  }
  return values;
}

export function hasChanged(start: EnteredValues, current: EnteredValues): boolean {
  for (const [field, value] of current) {
    if (value !== (start.get(field) ?? "")) return true;
  }
  return false;
}

export function isSamePageNavigation(href: string, currentHref: string): boolean {
  try {
    const target = new URL(href, currentHref);
    const current = new URL(currentHref);
    return target.origin === current.origin && target.pathname === current.pathname && target.search === current.search;
  } catch {
    return false;
  }
}
