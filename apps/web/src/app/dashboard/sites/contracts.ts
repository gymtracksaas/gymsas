export type Site = {
  id: string;
  organizationId: string;
  name: string;
  timezone: string;
  cashClosingTime?:string;
};

export type SiteFormState =
  | { status: "idle" }
  | { status: "saved" }
  | { status: "error"; message: string; field?: "name" | "timezone"; refresh?: boolean };

export const SITE_LIMIT_MESSAGE =
  "Vous avez atteint la limite de sites. Contactez les administrateurs de la plateforme pour ajouter un site.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function siteResponse(organizationId: string, siteId?: string) {
  return (value: unknown): Site => {
    if (!value || typeof value !== "object") throw new Error("Invalid site response");
    const { id, organizationId: org, name, timezone, cashClosingTime } = value as Record<string, unknown>;
    if (typeof id !== "string" || !UUID.test(id) || (siteId && id !== siteId.toLowerCase()) ||
      org !== organizationId.toLowerCase() || typeof name !== "string" || !name ||
      typeof timezone !== "string" || !timezone || (cashClosingTime!==undefined&&(typeof cashClosingTime!=="string"||!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(cashClosingTime)))) {
      throw new Error("Invalid site response");
    }
    return { id, organizationId: organizationId.toLowerCase(), name, timezone, ...(typeof cashClosingTime==="string"?{cashClosingTime}:{}) };
  };
}

export function sitesResponse(organizationId: string) {
  return (value: unknown): { items: Site[]; siteLimit: number } => {
    if (!value || typeof value !== "object") throw new Error("Invalid sites response");
    const { items, siteLimit } = value as Record<string, unknown>;
    if (!Array.isArray(items) || typeof siteLimit !== "number" ||
      !Number.isSafeInteger(siteLimit) || siteLimit < 1) {
      throw new Error("Invalid sites response");
    }
    return { items: items.map(siteResponse(organizationId)), siteLimit };
  };
}
