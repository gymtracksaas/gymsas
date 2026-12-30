import { asRecord } from "../../../lib/record.ts";

export const GYM_PATH = "/dashboard/gym";
const GYM_NAME_MIN_LENGTH = 2;
export const GYM_NAME_MAX_LENGTH = 150;
export const GYM_ADDRESS_MAX_LENGTH = 300;
export const UNCERTAIN_SAVE_MESSAGE =
  "La connexion a été interrompue pendant l’enregistrement. Rechargez la page pour vérifier ce qui a été enregistré.";

export interface InsuranceSettings {
  enabled: boolean;
  kind: "once" | "yearly" | "calendar";
  priceMinor: string | null;
  required: boolean;
}

export function parseInsuranceSettings(value: unknown): InsuranceSettings {
  const row = asRecord(value);
  if (!row || typeof row.enabled !== "boolean" || typeof row.required !== "boolean"
    || (row.kind !== "once" && row.kind !== "yearly" && row.kind !== "calendar")) {
    throw new Error("Invalid insurance settings");
  }
  const priceMinor = row.priceMinor;
  if (priceMinor === null) {
    if (row.enabled) throw new Error("Invalid insurance price");
  } else if (typeof priceMinor !== "string" || !/^[1-9][0-9]{0,11}$/.test(priceMinor)) throw new Error("Invalid insurance price");
  return { enabled: row.enabled, kind: row.kind, priceMinor, required: row.required };
}

export function insurancePriceMinor(value: string): string | null {
  const match = /^(0|[1-9][0-9]{0,9})(?:[.,]([0-9]{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const minor = `${match[1]}${(match[2] ?? "").padEnd(2, "0")}`.replace(/^0+/, "");
  return minor || null;
}

export interface GymDetails {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  logoVersion: string | null;
  insurance?: InsuranceSettings;
}

export interface GymDetailsDraft {
  name: string;
  phone: string;
  address: string;
}

export type SaveGymDetailsResult =
  | { ok: true; details: GymDetails }
  | { ok: false; field?: "name" | "phone" | "address"; message: string };

export type SaveGymDetailsAction = (
  organizationId: string,
  draft: GymDetailsDraft,
) => Promise<SaveGymDetailsResult>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const ADDRESS_CONTROL_CHARS = /[\u0000-\u0009\u000b-\u001f\u007f]/;

function optionalText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error("Invalid gym details field");
  return value;
}

export function parseGymDetails(value: unknown): GymDetails {
  const row = asRecord(value);
  if (!row) throw new Error("Invalid gym details response");
  const id = typeof row.id === "string" && UUID.test(row.id) ? row.id : null;
  const name = typeof row.name === "string" && row.name.trim() !== "" ? row.name : null;
  if (!id || !name) throw new Error("Invalid gym details response");
  const rawLogo = optionalText(row.logoVersion);
  if (rawLogo !== null && !UUID.test(rawLogo)) throw new Error("Invalid gym logo version");
  return {
    id,
    name,
    phone: optionalText(row.phone),
    email: optionalText(row.email),
    address: optionalText(row.address),
    logoVersion: rawLogo,
    ...(row.insurance === undefined ? {} : { insurance: parseInsuranceSettings(row.insurance) }),
  };
}

export function normalizeMoroccanPhoneInput(value: string): string | null {
  const text = value.trim().replace(/[ \u00a0\u202f.-]/g, "");
  const compact = text.replace(/[()]/g, "");
  if (!/^\+?[0-9]+$/.test(compact) || /^00[5-7][0-9]{8}$/.test(compact)) return null;
  const number = compact.replace(/^00/, "+").replace(/^\+(3[123]|4[149])0/, "+$1");
  const moroccan = /^(?:\+?2120?|0)?([5-7][0-9]{8})$/.exec(number);
  if (moroccan) return `+212${moroccan[1]}`;
  if (text.includes("(0)") && !/^\+(?:3[123]|4[149])/.test(number)) return null;
  return /^\+(?!212|(?:3[123]|4[149])0)[1-9][0-9]{7,14}$/.test(number) ? number : null;
}

export function validateGymDetailsInput(
  draft: GymDetailsDraft,
):
  | { ok: true; payload: { name: string; phone: string | null; address: string | null } }
  | { ok: false; field: "name" | "phone" | "address"; message: string } {
  if (typeof draft.name !== "string" || CONTROL_CHARS.test(draft.name)) {
    return { ok: false, field: "name", message: "Indiquez un nom valide pour votre salle." };
  }
  const name = draft.name.trim().replace(/\s+/g, " ");
  if (name.length < GYM_NAME_MIN_LENGTH) {
    return { ok: false, field: "name", message: "Le nom de la salle doit contenir au moins 2 caractères." };
  }
  if (name.length > GYM_NAME_MAX_LENGTH) {
    return { ok: false, field: "name", message: "Le nom de la salle ne doit pas dépasser 150 caractères." };
  }

  let phone: string | null = null;
  const trimmedPhone = typeof draft.phone === "string" ? draft.phone.trim() : "";
  if (trimmedPhone !== "") {
    if (CONTROL_CHARS.test(trimmedPhone)) {
      return { ok: false, field: "phone", message: "Saisissez un numéro de téléphone valide (ex. 06 12 34 56 78)." };
    }
    const normalized = normalizeMoroccanPhoneInput(trimmedPhone);
    if (!normalized || normalized.length > 30) {
      return {
        ok: false,
        field: "phone",
        message: "Saisissez un numéro marocain valide (ex. 06 12 34 56 78 ou +212 6 12 34 56 78).",
      };
    }
    phone = normalized;
  }

  let address: string | null = null;
  const trimmedAddress =
    typeof draft.address === "string" ? draft.address.replace(/\r\n?/g, "\n").trim() : "";
  if (trimmedAddress !== "") {
    if (ADDRESS_CONTROL_CHARS.test(trimmedAddress)) {
      return { ok: false, field: "address", message: "L’adresse contient un caractère non pris en charge." };
    }
    if (trimmedAddress.length > GYM_ADDRESS_MAX_LENGTH) {
      return { ok: false, field: "address", message: "L’adresse ne doit pas dépasser 300 caractères." };
    }
    address = trimmedAddress;
  }

  return { ok: true, payload: { name, phone, address } };
}
