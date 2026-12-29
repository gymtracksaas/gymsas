"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { isAdminSessionFailure } from "@/lib/api/admin";
import {
  assignGymSubscription, cancelGymSubscription, cancelGymSubscriptionPayment, changeGymSubscriptionEnd,
  checkAdminWhatsappTarget, createGymtrackPlan, previewCancelGymSubscriptionPayment, recordGymSubscriptionPayment,
  subscriptionErrorMessage, updateGymtrackPlan, type AdminWhatsappTarget, type PaymentCancelPreview,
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
    changeGymSubscriptionEnd(organizationId, subscriptionId, formData.has("days") ? {
      days: Number(text(formData, "days")), reason: text(formData, "reason") ?? "",
      expectedEndsAt: text(formData, "expectedEndsAt") ?? "",
    } : text(formData, "endsOn")));
}

export async function cancelSubscriptionAction(
  organizationId: string, subscriptionId: string, previous: SubscriptionActionState,
) {
  return save(previous, organizationDetailHref(organizationId), () => cancelGymSubscription(organizationId, subscriptionId));
}

export async function recordGymPaymentAction(
  organizationId: string,
  subscriptionId: string,
  previous: SubscriptionActionState,
  formData: FormData,
): Promise<SubscriptionActionState> {
  return save(previous, organizationDetailHref(organizationId), () =>
    recordGymSubscriptionPayment(organizationId, subscriptionId, {
      id: text(formData, "id") ?? "",
      amount: text(formData, "amount"),
      paidOn: text(formData, "paidOn"),
      methodNote: text(formData, "methodNote"),
      newEndsOn: text(formData, "newEndsOn"),
    }));
}

export type PreviewCancelPaymentResult =
  | { readonly ok: true; readonly preview: PaymentCancelPreview }
  | { readonly ok: false; readonly message: string };

export async function previewCancelGymPaymentAction(
  organizationId: string,
  paymentId: string,
): Promise<PreviewCancelPaymentResult> {
  try {
    const preview = await previewCancelGymSubscriptionPayment(organizationId, paymentId);
    return { ok: true, preview };
  } catch (error) {
    if (isAdminSessionFailure(error)) {
      redirect("/login");
    }
    return { ok: false, message: subscriptionErrorMessage(error) };
  }
}

export async function cancelGymPaymentAction(
  organizationId: string,
  paymentId: string,
  previous: SubscriptionActionState,
  formData: FormData,
): Promise<SubscriptionActionState> {
  const expectedTimelineVersion = text(formData, "expectedTimelineVersion");
  const hasConfirmed = formData.has("confirmedEndsOn");
  return save(previous, organizationDetailHref(organizationId), () =>
    cancelGymSubscriptionPayment(organizationId, paymentId, {
      reason: text(formData, "reason"),
      ...(expectedTimelineVersion ? { expectedTimelineVersion } : {}),
      ...(hasConfirmed ? { confirmedEndsOn: text(formData, "confirmedEndsOn") || null } : {}),
      correctionReason: text(formData, "correctionReason"),
    }));
}

export type AdminWhatsappCheckResult =
  | { readonly ok: true; readonly target: AdminWhatsappTarget }
  | { readonly ok: false; readonly message: string };

export async function checkAdminWhatsappAction(
  organizationId: string,
): Promise<AdminWhatsappCheckResult> {
  try {
    const target = await checkAdminWhatsappTarget(organizationId);
    return { ok: true, target };
  } catch (error) {
    if (isAdminSessionFailure(error)) {
      redirect("/login");
    }
    return { ok: false, message: subscriptionErrorMessage(error) };
  }
}
