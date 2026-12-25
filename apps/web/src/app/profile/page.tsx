import Link from "next/link";
import { redirect } from "next/navigation";

import { AppScreen } from "@/components/app-screen";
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

  return <AppScreen eyebrow="Mon compte" lead="Gérez la photo associée à votre compte. Elle apparaît sur votre fiche personnel dans les salles où vous travaillez." title="Mon profil" width="wide">
    <Card className="max-w-2xl gap-6 rounded-2xl p-5 sm:p-7">
      <ProfilePhoto editable kind="me" label={email} />
      <div>
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Adresse e-mail</p>
        <p className="mt-1 break-all text-sm">{email}</p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Link className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 font-medium no-underline hover:bg-muted/50" href="/dashboard" prefetch={false}>Retour au tableau de bord</Link>
        <form action="/logout" method="POST"><button className="min-h-11 rounded-lg border border-border px-4 font-medium hover:bg-muted/50" type="submit">Se déconnecter</button></form>
      </div>
    </Card>
  </AppScreen>;
}
