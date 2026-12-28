import { tryRequestGymtrackImportTemplate } from "@/lib/api/server-api";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organization");
  const rawFormat = url.searchParams.get("format") ?? "xlsx";
  if (!organizationId || !UUID.test(organizationId) || (rawFormat !== "xlsx" && rawFormat !== "csv")) {
    return new Response("Paramètres de modèle invalides.", { status: 400, headers: NO_STORE });
  }

  const result = await tryRequestGymtrackImportTemplate(rawFormat, {
    organizationId: organizationId.toLowerCase(),
    signal: request.signal,
  });
  if (!result.ok) {
    const status = result.error.status || 503;
    return Response.json({ code: result.error.code ?? "SERVICE_UNAVAILABLE" }, { status, headers: NO_STORE });
  }

  const bytes = await result.data.arrayBuffer().catch(() => null);
  if (!bytes) {
    return new Response("Modèle indisponible.", { status: 502, headers: NO_STORE });
  }

  const contentType = rawFormat === "csv"
    ? "text/csv; charset=utf-8"
    : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const filename = rawFormat === "csv"
    ? "modele-import-membres-gymtrack.csv"
    : "modele-import-membres-gymtrack.xlsx";

  return new Response(bytes, {
    status: 200,
    headers: {
      ...NO_STORE,
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
