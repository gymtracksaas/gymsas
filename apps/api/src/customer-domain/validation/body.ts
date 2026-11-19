import { invalidRequest } from '../errors/customer-domain.error.js';

export type FieldValidator = (value: unknown) => unknown;
export function bodyRecord(
  value: unknown,
  allowed: readonly string[],
  patch = false,
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    invalidRequest();
  const entries = Object.entries(value);
  if (
    (patch && entries.length === 0) ||
    entries.some(
      ([key, entry]) => !allowed.includes(key) || entry === undefined,
    )
  )
    invalidRequest();
  return Object.fromEntries(entries);
}
export function validatedFields<T extends Record<string, FieldValidator>>(
  body: Record<string, unknown>,
  fields: T,
): Partial<{ [K in keyof T]: ReturnType<T[K]> }> {
  const result: Record<string, unknown> = {};
  for (const [key, validate] of Object.entries(fields)) {
    if (Object.hasOwn(body, key)) result[key] = validate(body[key]);
  }
  // Each output key is produced by its declared validator, with omission preserved.
  return result as Partial<{ [K in keyof T]: ReturnType<T[K]> }>;
}
export function required(
  body: Record<string, unknown>,
  fields: readonly string[],
): void {
  if (fields.some((key) => !Object.hasOwn(body, key))) invalidRequest();
}
