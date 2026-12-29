"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { AlertTriangle, X } from "lucide-react";

import { GymtrackWhatsappContact } from "@/components/gymtrack-whatsapp-contact";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  dismissReminderForDay,
  isReminderDismissedForDay,
  subscriptionHref,
  subscriptionReminderCopy,
  type OwnerSubscription,
} from "../../subscription/contracts";

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => { listeners.delete(listener); };
  }
  const onStorage = () => listener();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function browserStorage() {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function SubscriptionReminderBanner({
  organizationId,
  organizationName,
  subscription,
}: {
  organizationId: string;
  organizationName?: string;
  subscription: OwnerSubscription | null;
}) {
  const copy = subscriptionReminderCopy(subscription);
  const dismissed = useSyncExternalStore(
    subscribe,
    () => (subscription && copy ? isReminderDismissedForDay(subscription, organizationId, browserStorage()) : false),
    () => false,
  );

  if (!subscription || !copy || dismissed) return null;

  const isExpired = copy.kind === "expired";

  function handleDismiss() {
    if (!subscription) return;
    dismissReminderForDay(subscription, organizationId, browserStorage());
    for (const listener of listeners) listener();
  }

  return (
    <section
      aria-labelledby="subscription-reminder-heading"
      role="status"
      className={cn(
        "flex flex-col gap-3 rounded-2xl border px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4 sm:px-5",
        isExpired
          ? "border-destructive/35 bg-destructive/8 text-foreground"
          : "border-amber-500/35 bg-amber-500/10 text-foreground",
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden="true"
          className={cn(
            "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full",
            isExpired ? "bg-destructive/15 text-destructive" : "bg-amber-500/20 text-amber-700 dark:text-amber-300",
          )}
        >
          <AlertTriangle className="size-4" />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-sm font-semibold leading-snug" id="subscription-reminder-heading">
            {copy.title}
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {copy.body}
          </p>
          <GymtrackWhatsappContact
            className="pt-1"
            compact
            context={isExpired ? "subscription_expired" : "subscription_ending_soon"}
            gymName={organizationName}
            planName={subscription.planName}
          />
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
        <Button asChild size="compact" variant="outline" className="min-h-11 px-3.5 sm:min-h-9">
          <Link href={subscriptionHref(organizationId)} prefetch={false}>
            Voir mon abonnement
          </Link>
        </Button>
        {!subscription.trial && <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Fermer ce rappel pour aujourd’hui"
          onClick={handleDismiss}
          className="size-11 shrink-0 sm:size-9"
        >
          <X aria-hidden="true" className="size-4" />
        </Button>}
      </div>
    </section>
  );
}
