import "server-only";

import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { ProfileSession } from "./profile-session";

export async function ProfileSessionBoundary({ children }: { children: ReactNode }) {
  const revision = (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null;
  return <ProfileSession revision={revision}>{children}</ProfileSession>;
}
