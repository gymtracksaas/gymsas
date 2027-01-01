"use server";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { mutationResponse, weekResponse,validMonday } from "./contracts";
export async function mutateSchedule(
  organizationId: string,
  operation: "settings" | "shifts" | "shifts/change" | "copy" | "requests" | "requests/respond",
  body: Record<string, unknown>,
) {
  const path = {
    settings: "/staff-schedule/settings",
    shifts: "/staff-schedule/shifts",
    "shifts/change": "/staff-schedule/shifts/change",
    copy: "/staff-schedule/copy",
    requests:"/staff-schedule/requests",
    "requests/respond":"/staff-schedule/requests/respond",
  }[operation];
  if (!path) return { ok: false as const, uncertain: false, message: "Opération inconnue." };
  const result = await createCustomerApiRequester().mutate({
    organizationId,
    path,
    method: "POST",
    body,
    validateResponse: mutationResponse,
  });
  return result.ok
    ? { ok: true as const, state:result.data.state }
    : {
        ok: false as const,
        uncertain: result.failure === "uncertain-mutation",
        message:
          result.failure === "uncertain-mutation"
            ? "Résultat incertain. Rechargez le planning avant de réessayer."
            : "Impossible de modifier le planning. Vérifiez les horaires et les autorisations.",
      };
}

export async function loadSwapWeek(organizationId:string,siteId:string,week:string){
  if(!/^[0-9a-f-]{36}$/i.test(siteId)||!validMonday(week))return {ok:false as const};
  const result=await createCustomerApiRequester()({organizationId,path:`/staff-schedule?siteId=${siteId}&week=${week}`,validateResponse:weekResponse});
  return result.ok?{ok:true as const,week:result.data}:{ok:false as const};
}
