import type { GymSubscription, GymSubscriptionSection } from "@/lib/api/admin-subscriptions";
import { AdminBadge } from "../../../_components/admin-badge";
import {
  dateInputValue, formatMad, formatMemberLimit, subscriptionDate, subscriptionState,
} from "../../../_components/subscription-text";
import { AssignSubscriptionForm, SubscriptionControls } from "./subscription-forms";

function period(subscription: { startsAt: string; endsAt: string | null }, timeZone: string): string {
  const start = subscriptionDate(subscription.startsAt, timeZone);
  return subscription.endsAt ? `${start} to ${subscriptionDate(subscription.endsAt, timeZone)}` : `From ${start}, no end date`;
}

function Fact({ label, children }: { label: string; children: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words font-medium">{children}</dd>
    </div>
  );
}

function SubscriptionLine({ subscription, organizationId, timeZone, now, last }: {
  subscription: GymSubscription; organizationId: string; timeZone: string; now: number; last: boolean;
}) {
  const started = Date.parse(subscription.startsAt) <= now;
  const running = !subscription.endsAt || Date.parse(subscription.endsAt) > now;
  return (
    <li className="rounded-xl border border-border bg-background/60 p-4 text-sm">
      <p className="break-words font-medium">
        {subscription.planName}{subscription.trial ? " (trial)" : ""}{subscription.cancelledAt ? " · Removed" : ""}
      </p>
      <p className="mt-1 text-muted-foreground">
        {period(subscription, timeZone)} · {subscription.priceMinor === null ? "No price" : formatMad(subscription.priceMinor)} · {formatMemberLimit(subscription.memberLimit)}
      </p>
      {subscription.cancelledAt === null && (running || last) ? (
        <SubscriptionControls organizationId={organizationId} subscription={subscription} started={started}
          endsOn={subscription.endsAt ? dateInputValue(subscription.endsAt, timeZone) : ""} />
      ) : null}
    </li>
  );
}

export function SubscriptionDetails({ section, organizationId, timeZone, now }: {
  section: GymSubscriptionSection; organizationId: string; timeZone: string; now: Date;
}) {
  const { current, items, plans } = section;
  const state = current && subscriptionState(current);
  const newest = items.find((item) => item.cancelledAt === null);
  return (
    <>
      {current && state ? (
        <div className="mt-5 space-y-4">
          <p><AdminBadge tone={state.tone}>{state.label}</AdminBadge></p>
          <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-3">
            <Fact label="Plan">{current.planName}</Fact>
            <Fact label="Dates">{period(current, timeZone)}</Fact>
            <Fact label="Member limit">{formatMemberLimit(current.memberLimit)}</Fact>
          </dl>
          {current.state === "expired" ? (
            <p className="text-sm text-muted-foreground">The gym keeps its access until you suspend it.</p>
          ) : null}
        </div>
      ) : <p className="mt-5 text-sm text-muted-foreground">This gym has no subscription yet.</p>}
      <div className="mt-5 border-t border-border/80 pt-5">
        <h3 className="text-xs font-medium text-muted-foreground">Give a plan</h3>
        <div className="mt-3">
          <AssignSubscriptionForm organizationId={organizationId} plans={plans} today={dateInputValue(now, timeZone)}
            canReplace={items.some((item) => item.cancelledAt === null && (!item.endsAt || Date.parse(item.endsAt) > now.getTime()))} />
        </div>
      </div>
      {items.length > 0 ? (
        <div className="mt-5 border-t border-border/80 pt-5">
          <h3 className="text-xs font-medium text-muted-foreground">All subscriptions</h3>
          <ul className="mt-3 space-y-3">
            {items.map((item) => (
              <SubscriptionLine key={item.id} subscription={item} organizationId={organizationId} timeZone={timeZone}
                now={now.getTime()} last={item.id === newest?.id} />
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}
