"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { isAdminSessionFailure } from "@/lib/api/admin";
import {
  assignGymSubscription, cancelGymSubscription, changeGymSubscriptionEnd, createGymtrackPlan, subscriptionErrorMessage,
  updateGymtrackPlan,
} from "@/lib/api/admin-subscriptions";
import { organizationDetailHref } from "./organizations/_components/organization-directory.ts";

export type SubscriptionActionState = { readonly error: string | null; readonly saved: number };

function text(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

async function save(
  previous: SubscriptionActionState, path: string, work: () => Promise<unknown>,
): Promise<SubscriptionActionState> {
  try {
    await work();
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    return { error: subscriptionErrorMessage(error), saved: previous.saved };
  }
  revalidatePath(path);
  return { error: null, saved: previous.saved + 1 };
}

const planInput = (formData: FormData) => ({
  name: text(formData, "name"), price: text(formData, "price"),
  durationMonths: text(formData, "durationMonths"), memberLimit: text(formData, "memberLimit"),
});

export async function createGymtrackPlanAction(previous: SubscriptionActionState, formData: FormData) {
  return save(previous, "/admin/plans", () => createGymtrackPlan(planInput(formData)));
}

export async function updateGymtrackPlanAction(planId: string, previous: SubscriptionActionState, formData: FormData) {
  return save(previous, "/admin/plans", () =>
    updateGymtrackPlan(planId, { ...planInput(formData), active: formData.get("active") === "on" }));
}

export async function assignSubscriptionAction(organizationId: string, previous: SubscriptionActionState, formData: FormData) {
  return save(previous, organizationDetailHref(organizationId), () => assignGymSubscription(organizationId, {
    id: text(formData, "requestId") ?? "",
    planId: text(formData, "planId"),
    startsOn: text(formData, "startsOn"),
    endsOn: text(formData, "endsOn"),
    trial: formData.get("trial") === "on",
    replacesCurrent: formData.get("replacesCurrent") === "on",
  }));
}

export async function changeSubscriptionEndAction(
  organizationId: string, subscriptionId: string, previous: SubscriptionActionState, formData: FormData,
) {
  return save(previous, organizationDetailHref(organizationId), () =>
    changeGymSubscriptionEnd(organizationId, subscriptionId, text(formData, "endsOn")));
}

export async function cancelSubscriptionAction(
  organizationId: string, subscriptionId: string, previous: SubscriptionActionState,
) {
  return save(previous, organizationDetailHref(organizationId), () => cancelGymSubscription(organizationId, subscriptionId));
}
