import type { ReminderPerson } from "../_components/member-message/reminder-reads.ts";
import type { Deadline } from "./contracts";

export type SelectedRows = ReadonlyMap<string, { position: number; person: ReminderPerson }>;

export function deadlineRowKey({ membershipId, periodId }: Pick<Deadline, "membershipId" | "periodId">): string {
  return periodId ?? membershipId;
}

function pageRows(rows: Deadline[], offset: number): SelectedRows {
  return new Map(rows.map((row, index) => {
    const { membershipId, memberId, siteId, periodId, name, phone, amountMinor } = row;
    return [deadlineRowKey(row), { position: offset + index, person: { membershipId, memberId, siteId, periodId, name, phone, amountMinor } }];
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
  const members = new Set<string>();
  return ordered.flatMap(({ person }) => {
    if (members.has(person.memberId)) return [];
    members.add(person.memberId);
    return [person];
  });
}
