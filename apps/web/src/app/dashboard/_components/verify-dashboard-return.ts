"use server";

import { cookies } from "next/headers";
import { getMeContext, type StaffRole } from "@/lib/api/me-context";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";

export async function verifyDashboardReturn(expected: {
  revision: string | null;
  email: string;
  organizationId: string;
  role: StaffRole;
}): Promise<"verified" | "changed" | "unavailable"> {
  const result = await getMeContext();
  if (!result.ok) return result.reason === "unavailable" ? "unavailable" : "changed";
  const revision = (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null;
  const organization = result.context.organizations.find((item) => item.id === expected.organizationId);
  return revision === expected.revision &&
    result.context.user.email === expected.email &&
    organization?.status === "active" &&
    organization.role === expected.role
    ? "verified"
    : "changed";
}
