import { recordListClass } from "../../_components/record-ui";
import type { Reminder } from "../../_components/member-message/last-reminder";
import { reminderLine } from "../../_components/member-message/reminder-lines";

export function RecentReminders({ reminders, timeZone }: { reminders: Reminder[]; timeZone: string }) {
  return <section aria-labelledby="member-reminders-title" className="flex min-w-0 flex-col gap-3">
    <h2 className="text-lg font-semibold" id="member-reminders-title">Derniers rappels</h2>
    {reminders.length ? <ul className={recordListClass}>
      {reminders.map((reminder) => {
        const { id, title, details, confirmation } = reminderLine(reminder, timeZone);
        return <li className="px-4 py-3 text-sm wrap-anywhere tabular-nums sm:px-5" key={id}>
          <p className="font-medium">{title}</p>
          <p className="mt-0.5 text-muted-foreground">{details}</p>
          <p className="mt-0.5 text-muted-foreground">{confirmation}</p>
        </li>;
      })}
    </ul> : <p className="text-sm text-muted-foreground">Aucun rappel confirmé.</p>}
  </section>;
}
