import type { ReminderPerson } from "../_components/member-message/reminder-reads.ts";
import type { Deadline } from "./contracts";

type SelectedRow = { position: number; date: string; person: ReminderPerson };
export type SelectedRows = ReadonlyMap<string, SelectedRow>;

export function deadlineRowKey({ membershipId, periodId }: Pick<Deadline, "membershipId" | "periodId">): string {
  return periodId ?? membershipId;
}

function pageRows(rows: Deadline[], offset: number): SelectedRows {
  return new Map(rows.map((row, index) => {
    const { membershipId, memberId, siteId, periodId, name, phone, date, amountMinor } = row;
    return [deadlineRowKey(row), { position: offset + index, date, person: { membershipId, memberId, siteId, periodId, name, phone, amountMinor } }];
  }));
}

export function selectRows(selected: SelectedRows, rows: Deadline[], offset: number, keys: string[], checked: boolean): SelectedRows {
  const next = new Map(selected);
  const shown = pageRows(rows, offset);
  for (const key of keys) {
    const entry = shown.get(key);
    if (checked && entry) next.set(key, entry);
    else next.delete(key);
  }
  return next;
}

export function selectedPeople(selected: SelectedRows, rows: Deadline[], offset: number): ReminderPerson[] {
  const shown = pageRows(rows, offset);
  const ordered = [...selected].map(([key, entry]) => shown.get(key) ?? entry).sort((a, b) => a.position - b.position);
  const members = new Map<string, SelectedRow>();
  for (const entry of ordered) {
    const kept = members.get(entry.person.memberId);
    if (!kept || (kept.person.amountMinor === null && entry.date > kept.date)) members.set(entry.person.memberId, entry);
  }
  return Array.from(members.values(), ({ person }) => person);
}
