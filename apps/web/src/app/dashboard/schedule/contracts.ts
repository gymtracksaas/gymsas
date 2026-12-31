export type Shift = {
  id: string;
  seriesId: string;
  staffId: string;
  staffName: string;
  day: string;
  start: string;
  end: string;
  weekly: boolean;
  needsReplacement: boolean;
  overlaps: { day: string; siteName: string; start: string; end: string }[];
};
export type Week = {
  schedule: {
    enabled: boolean;
    siteName: string;
    staff: { id: string; name: string }[];
    shifts: Shift[];
  };
  canEdit: boolean;
  canConfigure: boolean;
  exceptions?: { seriesId: string; day: string }[];
};
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid schedule");
  return value as Record<string, unknown>;
}
function str(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid schedule");
  return value;
}
function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Invalid schedule");
  return value;
}
function list<T>(value: unknown, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error("Invalid schedule");
  return value.map(parse);
}
export function weekResponse(value: unknown): Week {
  const root = object(value),
    schedule = object(root.schedule);
  return {
    ...(root.exceptions === undefined
      ? {}
      : {
          exceptions: list(root.exceptions, (v) => {
            const x = object(v);
            return { seriesId: str(x.seriesId), day: str(x.day) };
          }),
        }),
    canEdit: bool(root.canEdit),
    canConfigure: bool(root.canConfigure),
    schedule: {
      enabled: bool(schedule.enabled),
      siteName: str(schedule.siteName),
      staff: list(schedule.staff, (v) => {
        const x = object(v);
        return { id: str(x.id), name: str(x.name) };
      }),
      shifts: list(schedule.shifts, (v) => {
        const x = object(v);
        return {
          id: str(x.id),
          seriesId: str(x.seriesId),
          staffId: str(x.staffId),
          staffName: str(x.staffName),
          day: str(x.day),
          start: str(x.start),
          end: str(x.end),
          weekly: bool(x.weekly),
          needsReplacement: bool(x.needsReplacement),
          overlaps: list(x.overlaps, (o) => {
            const y = object(o);
            return {
              day: str(y.day),
              siteName: str(y.siteName),
              start: str(y.start),
              end: str(y.end),
            };
          }),
        };
      }),
    },
  };
}
export function addDay(date: string, days: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
export function monday(date: string) {
  return addDay(date, -((new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7));
}
export function validMonday(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value &&
    monday(value) === value
  );
}
export function mutationResponse(value: unknown) {
  return object(value);
}
