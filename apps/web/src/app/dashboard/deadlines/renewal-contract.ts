import type { ResponseValidator } from "@/lib/api/customer-api";

import { parseReceiptSummary, type ReceiptSummary } from "./receipt.ts";

export interface RenewalPlan {
  id: string;
  name: string;
  price: string;
  months: number;
}

export interface RenewalOptions {
  start: string;
  isLate: boolean;
  expiredOn: string | null;
  defaultStart: string;
  contiguousStart: string;
  todayStart: string;
  planId: string;
  plans: RenewalPlan[];
}

export interface RenewalResult {
  id: string;
  periodId: string;
  receipt: ReceiptSummary;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRICE = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid renewal response");
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid renewal field");
  return value;
}

function date(value: unknown): string {
  const text = string(value);
  if (!DATE.test(text)) throw new Error("Invalid renewal date");
  return text;
}

function nullableDate(value: unknown): string | null {
  return value === null ? null : date(value);
}

export const parseRenewalOptions: ResponseValidator<RenewalOptions> = (value) => {
  const row = record(value);
  const plans = row.plans;
  const isLate = row.isLate;
  if (!Array.isArray(plans)) throw new Error("Missing plans");
  if (typeof isLate !== "boolean") throw new Error("Invalid renewal signal");
  const expiredOn = nullableDate(row.expiredOn);
  const defaultStart = date(row.defaultStart);
  const contiguousStart = date(row.contiguousStart);
  const todayStart = date(row.todayStart);
  const planId = string(row.planId);
  if (date(row.start) !== defaultStart || defaultStart !== (isLate ? todayStart : contiguousStart) || isLate !== (expiredOn !== null)) {
    throw new Error("Inconsistent renewal default");
  }
  if (!UUID.test(planId)) throw new Error("Invalid renewal plan reference");
  return {
    start: defaultStart,
    isLate,
    expiredOn,
    defaultStart,
    contiguousStart,
    todayStart,
    planId,
    plans: plans.map((raw) => {
      const plan = record(raw);
      const months = plan.months;
      const price = string(plan.price);
      if (typeof months !== "number" || !Number.isSafeInteger(months) || months <= 0 || !PRICE.test(price)) {
        throw new Error("Invalid renewal plan");
      }
      return { id: string(plan.id), name: string(plan.name), price, months };
    }),
  };
};

export const parseRenewalResult: ResponseValidator<RenewalResult> = (value) => {
  const row = record(value);
  return {
    id: string(row.id),
    periodId: string(row.periodId),
    receipt: parseReceiptSummary(row.receipt),
  };
};

export const renewalFailureMessages = {
  CASH_CODE_REQUIRED: "Un code de caisse à 4 chiffres est requis. Rouvrez cette fenêtre pour saisir votre code, ou configurez-le d’abord.",
  CASH_CODE_INVALID: "Code de caisse incorrect.",
  CASH_CODE_LOCKED: "Trop de tentatives. Réessayez dans 15 minutes.",
  REAUTH_REQUIRED: "Votre mot de passe n’a pas été confirmé.",
  BUSINESS_CONFLICT: "La situation a changé. Vérifiez l’abonnement ou le reçu avant de recommencer.",
  FORBIDDEN: "Vous ne pouvez pas effectuer cette opération.",
} as const;
