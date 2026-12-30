import type { CustomerFailure } from "@/lib/api/customer-api";
import { deadlineFilters, exportDeadlines, type DeadlineSearch } from "../data";

const failureStatuses: Partial<Record<CustomerFailure, number>> = {
  validation: 400, unauthenticated: 401, forbidden: 403,
};

export async function GET(request: Request) {
  const params: DeadlineSearch = {};
  const headers = { "Cache-Control": "private, no-store" };
  for (const [key, value] of new URL(request.url).searchParams) {
    if (!["organization", "view", "siteId", "late", "ends"].includes(key) || Object.hasOwn(params, key)) {
      return new Response("Filtres d’export invalides.", { status: 400, headers });
    }
    params[key] = value;
  }
  const filters = deadlineFilters(params);
  if (!filters || typeof params.organization !== "string") {
    return new Response("Filtres d’export invalides.", { status: 400, headers });
  }

  const result = await exportDeadlines(params.organization, filters, request.signal);
  if (!result.ok) {
    if (result.status === 413 && result.code === "DEADLINE_EXPORT_TOO_LARGE") {
      return Response.json({ code: "DEADLINE_EXPORT_TOO_LARGE" }, { status: 413, headers });
    }
    const status = failureStatuses[result.failure] ?? 503;
    return new Response(status === 403 ? "Accès refusé." : "L’export des échéances est indisponible.", { status, headers });
  }

  return new Response(result.data, {
    headers: {
      ...headers,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="gymtrack-echeances.csv"',
    },
  });
}
