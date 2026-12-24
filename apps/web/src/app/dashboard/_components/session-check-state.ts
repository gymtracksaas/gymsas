export const SESSION_CHECK_SCREEN_DELAY_MS = 400;
export const SESSION_CHECK_SLOW_MS = 8_000;

export type SessionCheckProgress = "covered" | "checking" | "slow";

const CHECKING_TITLE = "Vérification de votre accès…";

export function sessionCheckMessage({ offline, failed, progress }: {
  offline: boolean;
  failed: boolean;
  progress: SessionCheckProgress;
}): { title: string; detail: string; retry: boolean } | null {
  if (offline) {
    return {
      title: "Vous êtes hors connexion.",
      detail: "Votre page revient dès que la connexion est rétablie.",
      retry: true,
    };
  }
  if (failed || progress === "slow") {
    return { title: CHECKING_TITLE, detail: "Cela prend plus de temps que d’habitude.", retry: true };
  }
  if (progress === "covered") return null;
  return { title: CHECKING_TITLE, detail: "Votre page revient dans un instant.", retry: false };
}
