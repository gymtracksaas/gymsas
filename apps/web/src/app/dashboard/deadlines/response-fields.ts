export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function createResponseReaders(errors: Record<"record" | "field" | "date", () => Error>) {
  function record(value: unknown): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw errors.record();
    }
    return value as Record<string, unknown>;
  }

  function string(value: unknown): string {
    if (typeof value !== "string") throw errors.field();
    return value;
  }

  function date(value: unknown): string {
    const text = string(value);
    if (!DATE.test(text)) throw errors.date();
    return text;
  }

  return { record, string, date };
}
