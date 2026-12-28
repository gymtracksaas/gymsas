"use server";

import { createCustomerApiRequester, type CustomerFailure } from "@/lib/api/customer-api";
import {
  closureCreateResponse,
  closureDetailResponse,
  closureExtendResponse,
  closurePreviewResponse,
  closureUndoResponse,
  type ClosureDetail,
  type ClosureExtendResult,
  type ClosurePreview,
  type ClosureUndoResult,
} from "./contracts";
import { validCalendarDate } from "../../../lib/api/timestamp.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]{16,200}$/;

export type ClosureFailure = { ok: false; message: string; outcomeUnknown?: boolean };
export type ClosurePreviewOutcome = { ok: true; preview: ClosurePreview } | ClosureFailure;
export type ClosureDetailOutcome = { ok: true; detail: ClosureDetail } | ClosureFailure;
export type ClosureExtendOutcome = { ok: true; result: ClosureExtendResult } | ClosureFailure;
export type ClosureUndoOutcome = { ok: true; result: ClosureUndoResult } | ClosureFailure;

function validUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function validKey(value: unknown): value is string {
  return typeof value === "string" && KEY.test(value);
}

function validRange(startsOn: unknown, endsOn: unknown): boolean {
  if (!validCalendarDate(startsOn) || !validCalendarDate(endsOn) || endsOn < startsOn) return false;
  const span = (Date.parse(`${endsOn}T00:00:00.000Z`) - Date.parse(`${startsOn}T00:00:00.000Z`)) / 86_400_000;
  return Number.isSafeInteger(span) && span <= 366;
}

function validReason(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const reason = value.trim();
  return reason.length > 0 && [...reason].length <= 500;
}

function failureMessage(failure: CustomerFailure, action: "preview" | "read" | "write"): string {
  if (failure === "organization-inactive") return "Cette salle est en lecture seule.";
  if (failure === "forbidden") return "Vous n’avez pas accès à cette fermeture ou à ce site.";
  if (failure === "not-found") return action === "read" ? "Cette fermeture n’existe plus." : "Ce site ou cette fermeture n’existe plus.";
  if (failure === "validation") return "Vérifiez le site, les dates et le motif.";
  if (failure === "conflict") return "Cette opération est en conflit avec une autre modification. Rechargez la page et réessayez.";
  if (failure === "uncertain-mutation") {
    return "Le résultat est inconnu. Vérifiez la page ou réessayez sans modifier les champs.";
  }
  if (failure === "unauthenticated") return "Votre session est terminée. Reconnectez-vous.";
  return "Le service est momentanément indisponible. Réessayez.";
}

export async function loadClosureDetailAction(input: { organizationId: string; id: string }): Promise<ClosureDetailOutcome> {
  if (!validUuid(input?.organizationId) || !validUuid(input?.id)) {
    return { ok: false, message: "Fermeture invalide." };
  }
  const response = await createCustomerApiRequester()({
    path: `/closures/${input.id}`,
    organizationId: input.organizationId,
    validateResponse: closureDetailResponse,
  });
  if (!response.ok) return { ok: false, message: failureMessage(response.failure, "read") };
  return { ok: true, detail: response.data };
}

export async function previewClosureAction(input: {
  organizationId: string;
  siteId: string;
  startsOn: string;
  endsOn: string;
}): Promise<ClosurePreviewOutcome> {
  if (!validUuid(input?.organizationId) || !validUuid(input?.siteId) || !validRange(input.startsOn, input.endsOn)) {
    return { ok: false, message: "Choisissez un site et des dates valides." };
  }
  const response = await createCustomerApiRequester().mutate({
    method: "POST",
    path: "/closures/preview",
    organizationId: input.organizationId,
    body: { siteId: input.siteId, startsOn: input.startsOn, endsOn: input.endsOn },
    validateResponse: closurePreviewResponse,
  });
  if (!response.ok) return { ok: false, message: failureMessage(response.failure, "preview") };
  return { ok: true, preview: response.data };
}

export async function createClosureAction(input: {
  organizationId: string;
  siteId: string;
  startsOn: string;
  endsOn: string;
  reason: string;
  key: string;
}): Promise<ClosureDetailOutcome> {
  if (!validUuid(input?.organizationId) || !validUuid(input?.siteId) || !validRange(input.startsOn, input.endsOn) ||
      !validReason(input.reason) || !validKey(input.key)) {
    return { ok: false, message: "Choisissez un site, des dates valides et un motif." };
  }
  const response = await createCustomerApiRequester().mutate({
    method: "POST",
    path: "/closures",
    organizationId: input.organizationId,
    idempotencyKey: input.key,
    body: { siteId: input.siteId, startsOn: input.startsOn, endsOn: input.endsOn, reason: input.reason.trim() },
    validateResponse: closureCreateResponse,
  });
  if (!response.ok) return { ok: false, message: failureMessage(response.failure, "write") };
  return { ok: true, detail: response.data };
}

export async function extendClosureAction(input: {
  organizationId: string;
  id: string;
  key: string;
}): Promise<ClosureExtendOutcome> {
  if (!validUuid(input?.organizationId) || !validUuid(input?.id) || !validKey(input.key)) {
    return { ok: false, message: "Fermeture invalide." };
  }
  const response = await createCustomerApiRequester().mutate({
    method: "POST",
    path: `/closures/${input.id}/extend`,
    organizationId: input.organizationId,
    idempotencyKey: input.key,
    body: {},
    validateResponse: closureExtendResponse,
  });
  if (!response.ok) return { ok: false, message: failureMessage(response.failure, "write") };
  return { ok: true, result: response.data };
}

export async function undoClosureAction(input: {
  organizationId: string;
  id: string;
  key: string;
}): Promise<ClosureUndoOutcome> {
  if (!validUuid(input?.organizationId) || !validUuid(input?.id) || !validKey(input.key)) {
    return { ok: false, message: "Fermeture invalide." };
  }
  const response = await createCustomerApiRequester().mutate({
    method: "POST",
    path: `/closures/${input.id}/undo`,
    organizationId: input.organizationId,
    idempotencyKey: input.key,
    body: {},
    validateResponse: closureUndoResponse,
  });
  if (!response.ok) return { ok: false, message: failureMessage(response.failure, "write") };
  return { ok: true, result: response.data };
}

