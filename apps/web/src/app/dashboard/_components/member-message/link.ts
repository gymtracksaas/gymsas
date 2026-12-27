import { normalizePhone } from "../../../../lib/phone.ts";

export const LONG_LINK_LENGTH = 4000;

export function whatsappDigits(raw: unknown): string | null {
  return typeof raw === "string" ? normalizePhone(raw)?.slice(1) ?? null : null;
}

function encodedMessage(message: string): string {
  return encodeURIComponent(message.replace(/\p{Surrogate}/gu, "\ufffd"));
}

export function whatsappHref(phone: string, message: string): string {
  const digits = whatsappDigits(phone);
  if (!digits) return "";
  return "https://wa.me/" + digits + "?text=" + encodedMessage(message);
}

export function isLongMessage(phone: string | null, message: string): boolean {
  return whatsappHref(phone && whatsappDigits(phone) ? phone : "+212600000000", message).length > LONG_LINK_LENGTH;
}
