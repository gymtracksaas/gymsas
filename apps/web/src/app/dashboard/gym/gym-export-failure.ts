const messages = new Map([
  ["REAUTH_REQUIRED", "Mot de passe incorrect. Réessayez."],
  ["GYM_EXPORT_RUNNING", "Un export de cette salle est déjà en cours. Réessayez dans une minute."],
  ["GYM_EXPORT_OUTDATED", "Un import a été annulé pendant la préparation. Préparez un nouvel export."],
  ["GYM_EXPORT_TOO_LARGE", "Les données de votre salle sont trop volumineuses pour ce fichier. Contactez GymTrack."],
  ["FORBIDDEN", "Seul le propriétaire de la salle peut exporter ses données."],
]);

const SESSION_ENDED = "Votre session est terminée. Reconnectez-vous.";
export const EXPORT_FAILED = "Le fichier n’a pas pu être préparé. Réessayez dans un instant.";

export function exportFailureMessage(status: number, body: unknown): string {
  const code = body && typeof body === "object" && "code" in body && typeof body.code === "string" ? body.code : "";
  return messages.get(code) ?? (status === 401 ? SESSION_ENDED : EXPORT_FAILED);
}
