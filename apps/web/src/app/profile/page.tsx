import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { ProfileSession } from "./profile-session";
import { redirect } from "next/navigation";

import { ActionLink, ActionRow, LogoutForm } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { SessionExpiryGuard } from "@/components/session-expiry-guard";
import { StateCardView } from "@/components/state-card";
import { Card } from "@/components/ui/card";
import { getRequestAuth } from "@/lib/api/auth";
import { serviceProblemState } from "@/lib/ui/presentation";
import { ProfilePhoto } from "../dashboard/_components/profile-photo";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const auth = await getRequestAuth();
  if (auth.failure) {
    return <AppScreen eyebrow="Mon compte" width="wide">
      <StateCardView headingId="profile-state" headingLevel={1} state={serviceProblemState("profile", "Votre profil est temporairement indisponible")} />
    </AppScreen>;
  }
  if (!auth.user || !auth.accessToken) redirect("/login");
  const email = auth.user.email ?? "Compte Gymtrack";

  const revision = (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null;
  return <SessionExpiryGuard><ProfileSession revision={revision}><AppScreen eyebrow="Mon compte" lead="Gérez la photo associée à votre compte. Elle apparaît sur votre fiche personnel dans les salles où vous travaillez." title="Mon profil" width="wide">
    <Card className="max-w-2xl gap-6 rounded-2xl p-5 sm:p-7">
      <ProfilePhoto editable kind="me" label={email} />
      <div>
        <p className="text-xs font-medium text-muted-foreground">Adresse e-mail</p>
        <p className="mt-1 break-all text-sm">{email}</p>
      </div>
      <ActionRow>
        <ActionLink emphasis="secondary" href="/dashboard">Retour au tableau de bord</ActionLink>
        <LogoutForm />
      </ActionRow>
    </Card>
  </AppScreen></ProfileSession></SessionExpiryGuard>;
}
